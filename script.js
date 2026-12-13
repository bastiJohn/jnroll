(() => {
  "use strict";

  // ---------- Supabase configuration (loaded from config.js, gitignored) ----------
  const cfg = window.JNR_CONFIG || {};
  const SUPABASE_URL = typeof cfg.SUPABASE_URL === "string" ? cfg.SUPABASE_URL.trim() : "";
  const SUPABASE_ANON_KEY = typeof cfg.SUPABASE_ANON_KEY === "string" ? cfg.SUPABASE_ANON_KEY.trim() : "";
  const isValidSupabaseUrl = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL);
  const isValidAnonKey = SUPABASE_ANON_KEY.length > 20
    && !SUPABASE_ANON_KEY.includes("YOUR-")
    && !SUPABASE_ANON_KEY.startsWith("sb_secret_");

  const sb = (window.supabase && isValidSupabaseUrl && isValidAnonKey)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

  // ---------- Menu (edit names here; photos are set in IMG below) ----------
  const BEVERAGES = [{ n: "Gulaman" }, { n: "Apple" }, { n: "Cucumber" }];
  const ROLLS     = [{ n: "Pastil Roll" }, { n: "Embutido Roll" }, { n: "Longganisa Roll" }];
  const ADDONS    = [{ n: "Extra Longganisa" }, { n: "Extra Pastil" }, { n: "Extra Embutido" }];

  const VALID_DRINKS = new Set(BEVERAGES.map(x => x.n));
  const VALID_ROLLS  = new Set(ROLLS.map(x => x.n));
  const VALID_ADDONS = new Set(ADDONS.map(x => x.n));

  // Photo for every item (optimized WebP assets under images/)
  const IMG = {
    "Gulaman": "images/gulaman.webp",
    "Apple": "images/icetea.webp",
    "Cucumber": "images/cucumber.webp",
    "Pastil Roll": "images/pastil.webp",
    "Embutido Roll": "images/embutido.webp",
    "Longganisa Roll": "images/longganisa.webp",
    "Extra Pastil": "images/pastil.webp",
    "Extra Embutido": "images/embutido.webp",
    "Extra Longganisa": "images/longganisa.webp"
  };

  // Prices below are only fallbacks. The real prices are read from the "prices" table.
  const PRICE = { combo: 49, addon: 9 };
  let DELIVERY_FEE = 10;
  const TABS = { "Order Combo": "combo", "Add-ons": "addon" };
  const ALLOWED_PAYMENTS = new Set(["GCash", "MariBank", "Cash on Delivery"]);
  const PH_PHONE_RE = /^(09|\+?639)[\d\s\-]{8,12}$/;
  const MAX_ITEM_QTY = 99;
  const MAX_CART_LINES = 30;
  const CACHE_TTL_MS = 60_000;
  const ORDER_COOLDOWN_MS = 5_000;
  const CONTACT_COOLDOWN_MS = 15_000;

  // Payment QR images (lossless PNGs under images/)
  const PAY_QR = {
    "GCash": "images/qr-gcash.png",
    "MariBank": "images/qr-maribank.png"
  };
  const PAY_INFO = {
    "GCash": "Send payment to GCash +63 0960 291 XXXX (FA***A DW*N A.), then enter the reference number below.",
    "MariBank": "Send payment to MariBank account XXXX3548 (FATIMA DWEN ALTURA), then enter the reference number below.",
    "Cash on Delivery": "Prepare the exact amount. You will pay the rider upon delivery."
  };

  const peso = n => "₱" + Number(n || 0).toFixed(2);
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const safeDate = d => {
    const dt = new Date(d);
    return Number.isNaN(dt.getTime())
      ? ""
      : dt.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  };
  const picHtml = list => list
    .filter(Boolean)
    .map(f => `<img src="${esc(f)}" alt="" loading="lazy" decoding="async">`)
    .join("");
  const imgsOf = x => x.kind === "combo" ? [IMG[x.roll], IMG[x.shake]] : [IMG[x.roll]];

  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  };

  // Validate and rebuild cart from allowlisted menu items to prevent localStorage tampering / XSS.
  function sanitizeCart(raw) {
    const clean = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    for (const item of Object.values(raw)) {
      if (Object.keys(clean).length >= MAX_CART_LINES) break;
      if (!item || typeof item !== "object") continue;
      const q = Math.floor(Number(item.q));
      if (!Number.isFinite(q) || q <= 0) continue;
      const clampedQ = Math.min(q, MAX_ITEM_QTY);

      if (item.kind === "combo" && VALID_ROLLS.has(item.roll) && VALID_DRINKS.has(item.shake)) {
        const key = `C|${item.shake}|${item.roll}`;
        clean[key] = {
          kind: "combo",
          shake: item.shake,
          roll: item.roll,
          name: `${item.roll} + ${item.shake}`,
          q: clean[key] ? Math.min(clean[key].q + clampedQ, MAX_ITEM_QTY) : clampedQ
        };
      } else if (item.kind === "addon" && VALID_ADDONS.has(item.roll)) {
        const key = `A|${item.roll}`;
        clean[key] = {
          kind: "addon",
          shake: null,
          roll: item.roll,
          name: item.roll,
          q: clean[key] ? Math.min(clean[key].q + clampedQ, MAX_ITEM_QTY) : clampedQ
        };
      }
    }
    return clean;
  }

  let cart = sanitizeCart(store.get("jnrCart2", {}));
  const mode = "Delivery";
  let tab = "Order Combo";
  const priceOf = x => PRICE[x.kind] ?? 0;

  // ---------- Views (slide + panorama) ----------
  const VIEWS = ["home", "order", "news", "about", "contact"];
  let cur = null, tm;
  const io = "IntersectionObserver" in window
    ? new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }), { threshold: 0.1 })
    : null;

  function watch(root = document) {
    root.querySelectorAll(".reveal:not(.in)").forEach(el => {
      el.style.setProperty("--i", Math.min([...el.parentNode.children].indexOf(el), 8));
      io ? io.observe(el) : el.classList.add("in");
    });
  }

  const showOnly = v => VIEWS.forEach(x => {
    const e = $("v-" + x);
    e.hidden = x !== v;
    e.className = "view";
  });

  function cartBtn() {
    $("cartToggle").hidden = !(cur === "order" && innerWidth <= 820);
  }

  function route() {
    const h = location.hash.slice(1), v = VIEWS.includes(h) ? h : "home";
    if (v === cur) return;
    clearTimeout(tm);
    document.querySelectorAll("#links a").forEach(a => a.classList.toggle("on", a.dataset.v === v));
    document.body.dataset.view = v;
    $("cart").classList.remove("open");
    const old = cur, dir = old ? Math.sign(VIEWS.indexOf(v) - VIEWS.indexOf(old)) : 0;
    cur = v;
    cartBtn();
    if (v === "news") loadNews();
    if (v === "about") loadReviews();
    if (!old || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      showOnly(v);
      scrollTo(0, 0);
      return;
    }
    showOnly(old);
    $("v-" + old).classList.add(dir > 0 ? "out-left" : "out-right");
    tm = setTimeout(() => {
      showOnly(v);
      scrollTo(0, 0);
      $("v-" + v).classList.add(dir > 0 ? "in-right" : "in-left");
    }, 330);
  }
  addEventListener("hashchange", route);
  addEventListener("resize", cartBtn);

  // Close open modals with Escape key
  addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    ["settings", "auth", "modal", "receipt"].forEach(id => {
      const m = $(id);
      if (m && !m.hidden) m.hidden = true;
    });
  });

  // ---------- Settings ----------
  function applySettings() {
    const s = store.get("jnrSettings", {});
    document.documentElement.dataset.theme = s.dark ? "dark" : "light";
    document.documentElement.classList.toggle("big", !!s.big);
    $("darkToggle").checked = !!s.dark;
    $("bigToggle").checked = !!s.big;
  }
  $("settingsBtn").onclick = () => { $("settings").hidden = false; };
  $("settings").onclick = e => {
    if (e.target === $("settings") || e.target.dataset.close !== undefined) $("settings").hidden = true;
  };
  [$("darkToggle"), $("bigToggle")].forEach(el => {
    el.onchange = () => {
      store.set("jnrSettings", { dark: $("darkToggle").checked, big: $("bigToggle").checked });
      applySettings();
    };
  });
  if (store.get("jnrSettings", null) === null && matchMedia("(prefers-color-scheme: dark)").matches) {
    store.set("jnrSettings", { dark: true });
  }

  // ---------- Log in / Sign up (Supabase Auth) ----------
  let authMode = "login", currentUser = null;
  const toUser = u => u
    ? { name: (u.user_metadata && u.user_metadata.name) || (u.email || "").split("@")[0], email: u.email }
    : null;
  const AVATARS = [
    "icecream", "local_cafe", "ramen_dining", "bakery_dining", "cake", "lunch_dining",
    "emoji_food_beverage", "restaurant", "kebab_dining", "sports_bar", "egg_alt", "nutrition"
  ];
  const av = e => `<span class="ms" aria-hidden="true">${avatarFor(e)}</span>`;

  function avatarFor(email) {
    let a = store.get("jnrAvatar:" + email, null);
    if (!a || !AVATARS.includes(a)) {
      a = AVATARS[Math.floor(Math.random() * AVATARS.length)];
      store.set("jnrAvatar:" + email, a);
    }
    return a;
  }

  function renderAuthBtn() {
    const b = $("authBtn");
    if (currentUser) {
      b.className = "pill avatar";
      b.innerHTML = av(currentUser.email);
      b.dataset.tip = currentUser.email;
      b.setAttribute("aria-label", "Account: " + currentUser.email);
    } else {
      b.className = "pill solid";
      b.textContent = "Log in";
      delete b.dataset.tip;
      b.setAttribute("aria-label", "Log in");
    }
  }

  async function loadMyOrders() {
    const box = $("myOrders");
    if (!box || !sb || !currentUser) return;
    const { data, error } = await sb.from("orders")
      .select("order_no,total,status,created_at")
      .order("created_at", { ascending: false })
      .limit(5);
    if (!$("myOrders")) return;
    if (error) {
      console.error("Order history load failed:", error);
      box.textContent = "Couldn't load your orders.";
      return;
    }
    box.textContent = data.length
      ? "Recent orders\n" + data.map(o => `${o.order_no}  ${peso(o.total)}  ${o.status}`).join("\n")
      : "No orders yet.";
  }

  async function initAuth() {
    if (!sb) return;
    const { data } = await sb.auth.getSession();
    currentUser = toUser(data.session && data.session.user);
    renderAuthBtn();
    sb.auth.onAuthStateChange((_e, session) => {
      currentUser = toUser(session && session.user);
      renderAuthBtn();
    });
  }

  function formatAuthError(error, isSignup) {
    const msg = (error && error.message) || "";
    if (/confirm/i.test(msg)) return "Your email isn't confirmed yet. Click the link in the email we sent you.";
    if (/invalid/i.test(msg)) return "Email or password is incorrect.";
    if (/rate|too many/i.test(msg)) return "Too many attempts. Please wait a moment and try again.";
    if (/already registered|exists/i.test(msg)) return "An account with this email may already exist. Try logging in.";
    return isSignup ? "Could not create your account right now. Please try again." : "Could not log in right now. Please try again.";
  }

  function renderAuth(msg = "", ok = false) {
    const u = currentUser;
    if (u) {
      $("authSheet").innerHTML = `<h2>${av(u.email)} Hi, ${esc(u.name)}</h2><p>${esc(u.email)}</p>
        <div class="rc rc-sm" id="myOrders">Loading your orders…</div>
        <button type="button" class="ghost close" id="out">Log out</button>
        <button type="button" class="main close" data-x>Close</button>`;
      loadMyOrders();
      $("out").onclick = async () => { if (sb) await sb.auth.signOut(); $("auth").hidden = true; };
    } else {
      const su = authMode === "signup";
      $("authSheet").innerHTML = `<h2>${su ? "Create account" : "Log in"}</h2>
        <form id="af" class="auth-form">
          ${su ? '<label>Name<input name="name" required maxlength="100" autocomplete="name"></label>' : ""}
          <label>Email<input name="email" type="email" required maxlength="120" autocomplete="email"></label>
          <label>Password<input name="pw" type="password" minlength="${su ? 8 : 6}" maxlength="128" required autocomplete="${su ? "new-password" : "current-password"}"></label>
          <p class="${ok ? "ok" : "err"}" role="status">${esc(msg)}</p>
          <button type="submit" class="main close">${su ? "Sign up" : "Log in"}</button>
        </form>
        <button type="button" class="ghost close" id="sw">${su ? "I already have an account" : "Create a new account"}</button>
        <button type="button" class="ghost close" data-x>Cancel</button>`;
      $("sw").onclick = () => { authMode = su ? "login" : "signup"; renderAuth(); };
      $("af").onsubmit = async e => {
        e.preventDefault();
        if (!sb) return renderAuth("The service is not connected right now. Please try again later.");
        const f = e.target;
        const email = f.email.value.trim().toLowerCase();
        const pw = f.pw.value;
        const submitBtn = f.querySelector("button[type=submit]");
        submitBtn.disabled = true;
        if (su) {
          const name = f.name.value.trim();
          if (!name) return renderAuth("Please enter your name.");
          const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { name } } });
          if (error) {
            console.error("Signup failed:", error);
            return renderAuth(formatAuthError(error, true));
          }
          if (!data.session) return renderAuth("Account created! Check your email to confirm it, then log in.", true);
        } else {
          const { error } = await sb.auth.signInWithPassword({ email, password: pw });
          if (error) {
            console.error("Login failed:", error);
            return renderAuth(formatAuthError(error, false));
          }
        }
        $("auth").hidden = true;
      };
    }
  }
  $("authBtn").onclick = () => { renderAuth(); $("auth").hidden = false; };
  $("auth").onclick = e => { if (e.target === $("auth") || e.target.dataset.x !== undefined) $("auth").hidden = true; };

  // ---------- News (latest 3 from the database, cached for 60s) ----------
  let lastNewsFetch = 0;
  async function loadNews(force = false) {
    const box = $("newsList");
    if (!sb) { box.innerHTML = "<p>News is unavailable right now.</p>"; return; }
    if (!force && lastNewsFetch && Date.now() - lastNewsFetch < CACHE_TTL_MS && box.children.length) return;
    box.innerHTML = "<p>Loading…</p>";
    const { data, error } = await sb.from("news")
      .select("id,published_at,title,body")
      .order("published_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(3);
    if (error) {
      console.error("News load failed:", error);
      box.innerHTML = "<p>Sorry, we couldn't load the news. Please try again later.</p>";
      return;
    }
    lastNewsFetch = Date.now();
    if (!data.length) { box.innerHTML = "<p>No news yet. Check back soon!</p>"; return; }
    box.innerHTML = data.map(n =>
      `<article class="post reveal"><small>${esc(safeDate(n.published_at + "T00:00:00"))}</small><h2>${esc(n.title)}</h2><p>${esc(n.body)}</p></article>`
    ).join("");
    watch(box);
  }

  // ---------- Customer reviews (the 3 latest positive 5-star reviews, cached for 60s) ----------
  const POSITIVE_WORDS = [
    // English
    "delicious", "tasty", "yummy", "love", "amazing", "awesome", "excellent", "great", "best", "perfect", "good",
    "fresh", "refreshing", "affordable", "worth", "recommend", "satisfied", "thank you", "thanks", "order again", "buy again",
    // Filipino
    "masarap", "napakasarap", "sarap", "ang sarap", "pinakamasarap", "malinamnam", "nakakabusog", "sulit", "mura",
    "abot-kaya", "abot kaya", "paborito", "gusto ko", "gustong-gusto", "maganda", "magaling", "ang galing", "mabilis",
    "salamat", "maraming salamat", "babalik", "bibili ulit", "order ulit"
  ];
  const REVIEWS_SHOWN = 3;
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const POSITIVE_RE = new RegExp("\\b(" + POSITIVE_WORDS.map(escRe).join("|") + ")", "i");

  function parseReview(row) {
    const m = /^(\u2B50{1,5}) \((\d)\/5\)\s*([\s\S]*)$/.exec(row.r_text || "");
    return m ? { stars: +m[2], text: m[3].trim(), name: row.r_name, at: row.r_at } : null;
  }
  const isGoodReview = rv => !!rv && rv.stars === 5 && rv.text.length >= 5 && POSITIVE_RE.test(rv.text);

  let lastReviewsFetch = 0;
  async function loadReviews(force = false) {
    const box = $("reviewsList");
    const note = t => { box.innerHTML = `<li class="muted">${esc(t)}</li>`; };
    if (!sb) { note("Reviews are unavailable right now."); return; }
    if (!force && lastReviewsFetch && Date.now() - lastReviewsFetch < CACHE_TTL_MS) return;
    const { data, error } = await sb.rpc("get_reviews", { p_limit: 40 });
    if (error) {
      console.error("Reviews load failed:", error);
      note("Reviews are unavailable right now.");
      return;
    }
    lastReviewsFetch = Date.now();
    const good = (data || []).map(parseReview).filter(isGoodReview).slice(0, REVIEWS_SHOWN);
    if (!good.length) { note("No reviews yet. Be the first to leave one!"); return; }
    box.innerHTML = good.map(rv =>
      `<li><div class="rstars" role="img" aria-label="5 out of 5 stars">★★★★★</div><p>“${esc(rv.text)}”</p><small>${esc(rv.name)} · ${esc(safeDate(rv.at))}</small></li>`
    ).join("");
  }

  // ---------- Prices from the database ----------
  async function loadPrices() {
    if (!sb) return;
    const { data, error } = await sb.from("prices").select("kind,price");
    if (error || !Array.isArray(data)) return;
    data.forEach(r => {
      const val = Number(r.price);
      if (!Number.isFinite(val) || val < 0) return;
      if (r.kind === "delivery_fee") DELIVERY_FEE = val;
      else if (Object.prototype.hasOwnProperty.call(PRICE, r.kind)) PRICE[r.kind] = val;
    });
    renderGrid();
    renderCart();
  }

  // ---------- POS ----------
  let selectedRoll = null;

  function items() {
    if (tab === "Add-ons") {
      return ADDONS.map(a => ({ k: "A|" + a.n, kind: "addon", roll: a.n, name: a.n, imgs: [IMG[a.n]], price: PRICE.addon }));
    }
    if (!selectedRoll) {
      return ROLLS.map(r => ({ k: `R|${r.n}`, step: "roll", name: r.n, imgs: [IMG[r.n]], price: PRICE.combo }));
    }
    return BEVERAGES.map(b => ({
      k: `C|${b.n}|${selectedRoll.n}`, kind: "combo", step: "drink",
      shake: b.n, roll: selectedRoll.n,
      name: `${selectedRoll.n} + ${b.n}`,
      imgs: [IMG[selectedRoll.n], IMG[b.n]], price: PRICE.combo
    }));
  }

  function renderTabs() {
    $("tabs").innerHTML = Object.keys(TABS)
      .map(t => `<button type="button" class="${t === tab ? "on" : ""}" data-t="${esc(t)}">${esc(t)}</button>`)
      .join("");
  }

  $("tabs").onclick = e => {
    const nextTab = e.target.dataset.t;
    if (nextTab && Object.prototype.hasOwnProperty.call(TABS, nextTab)) {
      tab = nextTab;
      selectedRoll = null;
      renderTabs();
      renderGrid();
    }
  };

  function renderGrid() {
    let html = "";
    if (TABS[tab] === "combo" && selectedRoll) {
      html += `<button type="button" class="card reveal" data-k="BACK"><div class="pic"><span class="ms" aria-hidden="true">arrow_back</span></div><h3>Pick a different roll</h3><p>Back</p></button>`;
    }
    html += items().map(p => {
      let priceLabel = peso(p.price);
      if (p.step === "roll") priceLabel = "Combo " + peso(p.price);
      if (p.step === "drink") priceLabel = "Complete combo";
      const duo = p.imgs.length > 1 ? " duo" : "";
      return `<button type="button" class="card reveal" data-k="${esc(p.k)}"><div class="pic${duo}">${picHtml(p.imgs)}</div><h3>${esc(p.name)}</h3><p>${esc(priceLabel)}</p></button>`;
    }).join("");
    $("grid").innerHTML = html;
    watch($("grid"));
  }

  function totals() {
    const sub = Object.values(cart).reduce((s, x) => s + priceOf(x) * x.q, 0);
    const fee = mode === "Delivery" && sub > 0 ? DELIVERY_FEE : 0;
    return { sub, fee, total: sub + fee };
  }

  function renderCart() {
    const keys = Object.keys(cart);
    $("items").innerHTML = keys.length
      ? keys.map(k => {
        const x = cart[k];
        return `<li><span class="ln"><span class="thumb">${picHtml(imgsOf(x))}</span><span>${esc(x.name)}<br><small>${esc(peso(priceOf(x)))}</small></span></span>
          <span class="qty"><button type="button" data-d="-1" data-k="${esc(k)}" aria-label="Less">−</button>${esc(x.q)}<button type="button" data-d="1" data-k="${esc(k)}" aria-label="More">+</button></span>
          <b>${esc(peso(priceOf(x) * x.q))}</b></li>`;
      }).join("")
      : `<li class="empty">Tap an item to start your order.</li>`;
    const t = totals();
    $("sub").textContent = peso(t.sub);
    $("fee").textContent = peso(t.fee);
    $("total").textContent = peso(t.total);
    $("feeRow").hidden = mode !== "Delivery";
    $("modeLabel").textContent = mode;
    $("badge").textContent = Object.values(cart).reduce((a, x) => a + x.q, 0);
    store.set("jnrCart2", cart);
  }

  $("grid").onclick = e => {
    const c = e.target.closest(".card");
    if (!c) return;
    if (c.dataset.k === "BACK") {
      selectedRoll = null;
      renderGrid();
      return;
    }
    const p = items().find(x => x.k === c.dataset.k);
    if (!p) return;
    if (p.step === "roll") {
      selectedRoll = { n: p.name };
      renderGrid();
      return;
    }
    if (cart[p.k]) {
      cart[p.k].q = Math.min(cart[p.k].q + 1, MAX_ITEM_QTY);
    } else if (Object.keys(cart).length < MAX_CART_LINES) {
      cart[p.k] = { kind: p.kind, shake: p.shake || null, roll: p.roll || null, name: p.name, q: 1 };
    }
    if (p.step === "drink") {
      selectedRoll = null;
      renderGrid();
    }
    renderCart();
  };

  $("items").onclick = e => {
    const k = e.target.dataset.k;
    if (!k || !Object.prototype.hasOwnProperty.call(cart, k)) return;
    const delta = Number(e.target.dataset.d);
    if (delta !== 1 && delta !== -1) return;
    cart[k].q = Math.min(cart[k].q + delta, MAX_ITEM_QTY);
    if (cart[k].q <= 0) delete cart[k];
    renderCart();
  };

  $("clear").onclick = () => { cart = {}; renderCart(); };
  $("cartToggle").onclick = () => $("cart").classList.toggle("open");

  // ---------- Checkout (saves the order in Supabase) ----------
  function updatePay() {
    const f = $("form"), p = f.pay.value;
    $("payNote").textContent = PAY_INFO[p] || "";
    $("refBox").hidden = p === "Cash on Delivery";
    f.ref.required = p !== "Cash on Delivery";
    $("mTotal").textContent = peso(totals().total);

    const qr = PAY_QR[p], img = $("qrImg");
    $("qrBox").hidden = !qr;
    if (qr) {
      $("qrCap").textContent = "Scan to pay with " + p;
      $("qrFile").textContent = "Add " + qr + " to your project folder";
      if (img.getAttribute("src") !== qr) {
        img.hidden = true;
        $("qrPh").hidden = false;
        img.alt = p + " QR code";
        img.src = qr;
      }
    }
  }
  $("qrImg").onload  = () => { $("qrImg").hidden = false; $("qrPh").hidden = true; };
  $("qrImg").onerror = () => { $("qrImg").hidden = true;  $("qrPh").hidden = false; };
  $("checkout").onclick = () => {
    if (!Object.keys(cart).length) { alert("Your order is empty. Add an item first."); return; }
    if (currentUser && !$("form").name.value) $("form").name.value = currentUser.name;
    updatePay();
    $("modal").hidden = false;
  };
  $("form").onchange = updatePay;
  $("cancel").onclick = () => { $("modal").hidden = true; };
  $("receipt").onclick = e => { if (e.target === $("receipt")) $("receipt").hidden = true; };

  let ordering = false, lastOrderAt = 0;
  $("form").onsubmit = async e => {
    e.preventDefault();
    if (ordering) return;
    if (!sb) { alert("Ordering isn't connected yet. Please try again later."); return; }
    if (Date.now() - lastOrderAt < ORDER_COOLDOWN_MS) {
      alert("Please wait a few seconds before placing another order.");
      return;
    }

    const f = e.target;
    const name = f.name.value.trim();
    const phone = f.phone.value.trim();
    const address = f.address.value.trim();
    const pay = f.pay.value;
    const ref = f.ref.value.trim();

    if (!name || name.length > 100) { alert("Please enter a valid name."); return; }
    if (!PH_PHONE_RE.test(phone)) { alert("Please enter a valid Philippine mobile number."); return; }
    if (address.length < 5 || address.length > 300) { alert("Please enter a complete delivery address."); return; }
    if (!ALLOWED_PAYMENTS.has(pay)) { alert("Please select a valid payment method."); return; }
    if (pay !== "Cash on Delivery" && (!ref || ref.length > 60)) {
      alert("Please enter your payment reference number.");
      return;
    }

    cart = sanitizeCart(cart);
    const cartItems = Object.values(cart);
    if (!cartItems.length) { alert("Your order is empty. Add an item first."); return; }

    const btn = f.querySelector("button.main");
    ordering = true;
    btn.disabled = true;
    btn.textContent = "Placing order…";

    const lines = cartItems.map(x => `${x.q} x ${x.name}  ${peso(priceOf(x) * x.q)}`).join("\n");
    const { data: o, error } = await sb.rpc("place_order", {
      p_name: name,
      p_phone: phone,
      p_address: address,
      p_pay: pay,
      p_ref: pay === "Cash on Delivery" ? null : ref,
      p_items: cartItems.map(x => ({ kind: x.kind, shake: x.shake, roll: x.roll, q: x.q }))
    });

    ordering = false;
    btn.disabled = false;
    btn.textContent = "Place order";

    if (error || !o) {
      console.error("Order placement failed:", error);
      alert("Sorry, we couldn't place your order right now. Please check your details and try again.");
      return;
    }

    lastOrderAt = Date.now();
    $("rcpt").innerHTML = `<h2>Order placed!</h2><div class="rc">${esc(`Order #${o.order_no}
Delivery\nTo: ${address}
Name: ${name}
------------------------
${lines}
------------------------
Subtotal ${peso(o.subtotal)}${+o.delivery_fee ? "\nDelivery " + peso(o.delivery_fee) : ""}
TOTAL    ${peso(o.total)}
Payment: ${pay}${pay !== "Cash on Delivery" && ref ? " (Ref " + ref + ")" : ""}`)}</div>
    <button type="button" class="main close" id="done">New order</button>`;
    cart = {};
    renderCart();
    $("modal").hidden = true;
    $("receipt").hidden = false;
    $("done").onclick = () => { f.reset(); $("receipt").hidden = true; };
  };

  // ---------- Contact form: a message OR a review (saved in the "messages" table) ----------
  function updateKind() {
    const f = $("contactForm"), review = f.elements.kind.value === "review";
    $("starsBox").hidden = !review;
    $("starsBox").disabled = !review;
    $("msgLabel").textContent = review ? "Your review" : "Message";
    f.elements.from_message.placeholder = review ? "Tell us what you liked. Salamat!" : "How can we help you?";
    $("contactBtn").textContent = review ? "Send review" : "Send message";
  }
  $("contactForm").addEventListener("change", e => { if (e.target.name === "kind") updateKind(); });
  $("reviewCta").addEventListener("click", () => {
    document.querySelector('#contactForm input[name="kind"][value="review"]').checked = true;
    updateKind();
  });

  let sendingContact = false, lastContactAt = 0;
  $("contactForm").onsubmit = async e => {
    e.preventDefault();
    if (sendingContact) return;
    const f = e.target, st = $("contactMsg"), btn = $("contactBtn");
    if (f.elements.website.value) return; // honeypot
    if (!sb) { st.className = "err"; st.textContent = "Messaging isn't connected yet. Please try again later."; return; }
    if (Date.now() - lastContactAt < CONTACT_COOLDOWN_MS) {
      st.className = "err";
      st.textContent = "Please wait a moment before sending another message.";
      return;
    }

    const fromName = f.elements.from_name.value.trim();
    const fromContact = f.elements.from_contact.value.trim();
    const rawMsg = f.elements.from_message.value.trim();
    if (!fromName || fromName.length > 100) { st.className = "err"; st.textContent = "Please enter your name."; return; }
    if (fromContact.length < 3 || fromContact.length > 120) { st.className = "err"; st.textContent = "Please enter a valid email or mobile number."; return; }
    if (rawMsg.length < 5 || rawMsg.length > 900) { st.className = "err"; st.textContent = "Message must be between 5 and 900 characters."; return; }

    const review = f.elements.kind.value === "review";
    let text = rawMsg;
    if (review) {
      const stars = Math.floor(Number(f.elements.rating.value));
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
        st.className = "err";
        st.textContent = "Please choose a star rating.";
        return;
      }
      text = "\u2B50".repeat(stars) + ` (${stars}/5)\n` + text;
    }

    sendingContact = true;
    btn.disabled = true;
    btn.textContent = "Sending…";
    st.textContent = "";

    const { error } = await sb.rpc("send_message", {
      p_name: fromName,
      p_contact: fromContact,
      p_message: text
    });

    sendingContact = false;
    btn.disabled = false;
    updateKind();

    if (error) {
      console.error("Message submit failed:", error);
      st.className = "err";
      st.textContent = "Sorry, we couldn't send that right now. Please try again later.";
      return;
    }

    lastContactAt = Date.now();
    f.reset();
    updateKind();
    st.className = "ok";
    st.textContent = review ? "Thank you for your review!" : "Thanks! We got your message and will reply soon.";
    if (review) lastReviewsFetch = 0;
  };

  applySettings();
  renderAuthBtn();
  renderTabs();
  renderGrid();
  renderCart();
  route();
  watch();
  initAuth();
  loadPrices();
})();
