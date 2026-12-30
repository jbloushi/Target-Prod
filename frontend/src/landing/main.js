// Styles are linked from the page (/src/styles/main.css here; precompiled
// /landing/landing.css in Target-Prod), so this module is CSS-free and portable.
import site from "./site.config.json";

window.__TARGET_APP_BOOTED__ = true;

const d = document;
const h = d.documentElement;
const $ = (s, el = d) => el.querySelector(s);
const $$ = (s, el = d) => [...el.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const isAr = () => h.lang === "ar";

/* ---------- contact details: everything comes from site.config.json ---------- */
const digits = (n) => String(n || "").replace(/\D/g, "");
const prettyPhone = (n) => {
  const s = digits(n); // 965 + 8 digits -> +965 6909 5959
  return s.startsWith("965") && s.length === 11 ? `+965 ${s.slice(3, 7)} ${s.slice(7)}` : `+${s}`;
};
function waHref(key) {
  const num = digits(site.whatsapp?.[key] ?? site.whatsapp?.main);
  const msg = site.whatsapp?.message?.[isAr() ? "ar" : "en"];
  return `https://wa.me/${num}${msg ? `?text=${encodeURIComponent(msg)}` : ""}`;
}
function applyContacts() {
  $$("[data-wa]").forEach((a) => (a.href = waHref(a.dataset.wa)));
  $$("[data-tel]").forEach((a) => {
    const n = site.phones?.[a.dataset.tel];
    if (!n) return a.remove();
    a.href = `tel:+${digits(n)}`;
    if (!a.hasAttribute("data-keep-text")) a.textContent = prettyPhone(n);
    a.setAttribute("aria-label", prettyPhone(n));
  });
  const mail = $("#mail"); // assembled in JS so the address isn't in the HTML for scrapers
  if (mail && site.email) { mail.textContent = site.email; mail.href = `mailto:${site.email}`; }
  const ig = $("#insta");
  if (ig && site.instagram) { ig.textContent = `@${site.instagram}`; ig.href = `https://www.instagram.com/${site.instagram}`; }
  const fl = $("#wa-float");
  if (fl) fl.hidden = site.whatsapp?.floatingButton === false;
}
applyContacts();

/* ---------- account: Login, or Dashboard when already signed in to the platform ---------- */
let signedIn = false;
try { signedIn = !!localStorage.getItem("token"); } catch { /* storage blocked: treat as guest */ }
$$(".auth-link").forEach((a) => {
  a.href = signedIn ? site.dashboardUrl || "/dashboard" : site.loginUrl || "/login";
  $$("[data-when]", a).forEach((el) => (el.hidden = el.dataset.when !== (signedIn ? "auth" : "guest")));
});
$("#yr").textContent = `2012–${new Date().getFullYear()}`;

/* ---------- language ---------- */
const trkin = $("#trkin");
function syncLang() {
  trkin.placeholder = isAr() ? trkin.dataset.ar : trkin.dataset.en;
  d.title = isAr() ? "الهدف المتحد التجارية | Target Logistics" : "Target Logistics | الهدف المتحد التجارية";
  applyContacts(); // WhatsApp prefilled message follows the language
}
syncLang();
$("#lang").addEventListener("click", () => {
  const l = isAr() ? "en" : "ar";
  h.lang = l;
  h.dir = l === "ar" ? "rtl" : "ltr";
  try { history.replaceState(null, "", (l === "en" ? "?lang=en" : location.pathname) + location.hash); } catch { /* sandboxed: keep going */ }
  syncLang();
});

/* ---------- mobile nav ---------- */
const nav = $("#nav"), burger = $("#burger");
burger.addEventListener("click", () => {
  const open = nav.classList.toggle("hidden") === false;
  burger.setAttribute("aria-expanded", open);
});
nav.addEventListener("click", (e) => {
  if (e.target.closest("a") && innerWidth < 1024) { nav.classList.add("hidden"); burger.setAttribute("aria-expanded", "false"); }
});

/* ---------- partner logos (traced SVGs, inlined so CSS can colour them) ---------- */
const logos = import.meta.glob("./assets/partners/*.svg", { query: "?raw", import: "default" }); // lazy: fetched near the section
const rail = $("#partner-rail");
async function fillLogos() {
  await Promise.all($$("[data-logo]", rail).map(async (li) => {
    const load = logos[`./assets/partners/${li.dataset.logo}.svg`];
    if (!load) return;
    const svg = await load();
    const name = li.textContent.trim();
    li.innerHTML = `<div class="partner-tile grid h-24 place-items-center rounded-card" role="img" aria-label="${name}"><span class="block h-9 w-full px-6" aria-hidden="true">${svg}</span></div>`;
  }));
}
if ("IntersectionObserver" in window) {
  const lo = new IntersectionObserver(([e]) => { if (e.isIntersecting) { lo.disconnect(); fillLogos(); } }, { rootMargin: "800px 0px" });
  lo.observe(rail);
} else fillLogos();

/* ---------- reveals + counters ---------- */
function count(el) {
  if (el._done) return;
  el._done = true;
  const n = +el.dataset.n, from = +(el.dataset.from || 0), pre = el.dataset.pre || "", t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 1200), v = Math.round(from + (n - from) * (1 - (1 - k) ** 3));
    el.textContent = pre + (v >= 10000 ? v.toLocaleString("en-US") : v);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
if ("IntersectionObserver" in window && !reduced) {
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add("in");
    $$("[data-n]", e.target).concat(e.target.matches("[data-n]") ? [e.target] : []).forEach(count);
    io.unobserve(e.target);
  }), { threshold: 0.15, rootMargin: "0px 0px -6% 0px" });
  $$("[data-reveal]").forEach((el) => io.observe(el));
} else {
  $$("[data-reveal]").forEach((el) => el.classList.add("in"));
}

/* ---------- scroll: progress bar + steps track ---------- */
const prog = $("#prog"), steps = $("#steps");
let ticking = false;
function onScroll() {
  ticking = false;
  const max = h.scrollHeight - innerHeight;
  prog.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
  const r = steps.getBoundingClientRect();
  const p = Math.min(1, Math.max(0, (innerHeight * 0.75 - r.top) / (r.height + innerHeight * 0.25)));
  steps.style.setProperty("--p", p.toFixed(3));
}
addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
requestAnimationFrame(onScroll); // first measure inside a frame, not as a forced reflow during startup

/* ---------- hero: SVG composition is the fallback; three.js scene loads lazily ---------- */
// The SVG starts still (no SMIL/CSS work during load). It only animates when it is
// the final visual: no WebGL, Save-Data, or the 3D scene failed. Reduced motion keeps it still.
const heroArt = $(".hero-art");
heroArt?.pauseAnimations?.();
const animateFallback = () => {
  if (reduced || !heroArt) return;
  heroArt.classList.add("run");
  heroArt.unpauseAnimations?.();
};
const stage = $("#hero-stage");
const hasWebGL = () => {
  try { const c = d.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; }
};
if (!stage || reduced || navigator.connection?.saveData) animateFallback();
else {
  // Load on the visitor's first interaction (or after 5 s) so three.js setup never
  // competes with first paint; the still SVG composition holds the space meanwhile.
  const EVENTS = ["pointermove", "pointerdown", "scroll", "keydown", "touchstart"];
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    EVENTS.forEach((ev) => window.removeEventListener(ev, start));
    if (!hasWebGL()) return animateFallback(); // probing WebGL spins up the GPU: do it here, not at startup
    import("./scene/hero.js").then((m) => m.mountHero(stage)).catch((e) => { console.warn("hero scene skipped", e); animateFallback(); });
  };
  EVENTS.forEach((ev) => addEventListener(ev, start, { once: true, passive: true }));
  const later = () => setTimeout(() => ("requestIdleCallback" in window ? requestIdleCallback(start, { timeout: 2000 }) : start()), 5000);
  d.readyState === "complete" ? later() : addEventListener("load", later, { once: true });
}

/* ---------- incoming origins: highlight the matching route in the hero ---------- */
$$("#origins [data-origin]").forEach((b) => b.addEventListener("click", () => {
  $$("#origins [data-origin]").forEach((x) => x.setAttribute("aria-pressed", x === b));
  d.dispatchEvent(new CustomEvent("target:origin", { detail: b.dataset.origin })); // the 3D scene listens (phase 3)
}));

/* ---------- tracking ---------- */
const form = $("#track"), msg = $("#trkmsg"), row = $("#trkrow");
form.addEventListener("submit", (e) => {
  e.preventDefault();
  // platform formats include TRK-KW-100234, DGR-10029, TGR…, carrier AWBs: keep hyphens, no forced prefix
  const v = trkin.value.replace(/\s+/g, "").toUpperCase().replace(/^-+|-+$/g, "");
  if (!/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(v)) {
    msg.textContent = isAr() ? "من فضلك اكتب رقم تتبع صحيح." : "Please enter a valid tracking number.";
    row.animate?.([{ transform: "translateX(-6px)" }, { transform: "translateX(6px)" }, { transform: "none" }], { duration: 300 });
    trkin.focus();
    return;
  }
  msg.textContent = "";
  // same site in production (target-kw.com/track/:id is the platform's public tracking page)
  location.href = site.trackingUrl.replace("{id}", encodeURIComponent(v));
});

/* ---------- video: autoplay muted only while visible ---------- */
const vid = $("#vid");
if (vid && "IntersectionObserver" in window && !reduced) {
  let manual = false, auto = false;
  vid.addEventListener("pause", () => { if (!auto) manual = true; });
  new IntersectionObserver(([e]) => {
    auto = true;
    if (e.isIntersecting && !manual && vid.paused) vid.play().catch(() => {});
    else if (!e.isIntersecting && !vid.paused) vid.pause();
    auto = false;
  }, { threshold: 0.5 }).observe(vid);
}
