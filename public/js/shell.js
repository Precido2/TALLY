// Tally app shell. The header, footer and theme live here and are built once. Switching pages swaps only the
// content of #view, so nothing reloads, the scroll and theme stay put, and the contributor's in-browser Fiber
// node keeps running while you look at other pages.

const PAGES = new Set(["/", "/how-it-works", "/how-to-use", "/simulator", "/team", "/contributor", "/activity", "/verify", "/pricing", "/faq", "/self-host", "/hosting"]);
const NAV = [["/how-it-works", "How it works"], ["/how-to-use", "How to use"], ["/team", "Team"], ["/contributor", "Contributor"], ["/activity", "Activity"], ["/verify", "Verify log"]];
const MORE = [["/simulator", "Simulator"], ["/pricing", "Price card"], ["/faq", "FAQ"], ["/self-host", "Self-host guide"]];
const REPO = "https://github.com/Precido2/TALLY";

const ICON = {
  sun: '<svg class="theme-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg class="theme-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  chev: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6"/></svg>',
};

const $ = (s, r = document) => r.querySelector(s);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const norm = (p) => (p === "/log" ? "/verify" : p.length > 1 ? p.replace(/\/+$/, "") : p);

// ---------- theme ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const m = $('meta[name="theme-color"]');
  if (m) m.content = t === "dark" ? "#0a1118" : "#0b7a5a";
}
const savedTheme = () => { try { return localStorage.getItem("tally.theme"); } catch { return null; } };
const systemTheme = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
applyTheme(savedTheme() || systemTheme());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!savedTheme()) applyTheme(systemTheme()); });

export function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 1800);
}
window.tallyToast = toast;

// ---------- chrome (built once) ----------
function buildChrome() {
  const header = $("#site-header");
  header.insertAdjacentHTML("beforebegin", `<div class="announce"><div class="wrap"><span>Tally runs on Fiber testnet with test CKB only.</span><a href="/hosting">Managed hosting is coming with mainnet</a></div></div>`);
  header.innerHTML = `
    <div class="wrap bar">
      <a class="brand" href="/" aria-label="Tally home"><img src="/assets/favicon.svg" alt="" width="32" height="32">Tally</a>
      <nav class="top" id="main-nav" aria-label="Main">
        ${NAV.map(([h, t]) => `<a href="${h}">${t}</a>`).join("")}
        <div class="more"><button type="button" aria-haspopup="true" aria-expanded="false">More ${ICON.chev}</button>
          <div class="menu">${MORE.map(([h, t]) => `<a href="${h}">${t}</a>`).join("")}</div></div>
        <a href="/hosting" class="hosting-link">Hosting</a>
      </nav>
      <div class="head-actions">
        <a class="btn small cta" href="/contributor">Start earning</a>
        <button type="button" class="icon-btn" id="theme-btn" aria-label="Switch between light and dark mode" title="Switch theme">${ICON.sun}${ICON.moon}</button>
        <button type="button" class="icon-btn burger" id="burger" aria-label="Open menu" aria-expanded="false" aria-controls="main-nav">${ICON.menu}</button>
      </div>
    </div>`;
  $("#site-footer").innerHTML = `
    <div class="wrap">
      <div class="foot-grid">
        <div class="foot-brand">
          <a class="brand" href="/"><img src="/assets/favicon.svg" alt="" width="32" height="32">Tally</a>
          <p>A running tab for dev teams on Fiber. Merged pull requests that pass fixed rules are paid instantly. Rules decide, not AI.</p>
        </div>
        <div><h4>Product</h4><ul><li><a href="/how-it-works">How it works</a></li><li><a href="/how-to-use">How to use</a></li><li><a href="/simulator">Simulator</a></li><li><a href="/pricing">Price card</a></li></ul></div>
        <div><h4>Use it</h4><ul><li><a href="/team">Team dashboard</a></li><li><a href="/contributor">Contributor</a></li><li><a href="/activity">Activity</a></li><li><a href="/verify">Verify the log</a></li></ul></div>
        <div><h4>Run it</h4><ul><li><a href="/hosting">Managed hosting</a></li><li><a href="/self-host">Self-host guide</a></li><li><a href="/faq">FAQ</a></li><li><a href="${REPO}" target="_blank" rel="noopener">Source on GitHub</a></li></ul></div>
      </div>
      <div class="foot-base"><span>© ${new Date().getFullYear()} Tally. Built on Fiber Network and Nervos CKB.</span><span>Testnet only. No real money moves.</span></div>
    </div>`;
  const top = document.createElement("button");
  top.className = "icon-btn to-top"; top.type = "button"; top.setAttribute("aria-label", "Back to top"); top.innerHTML = ICON.up;
  top.onclick = () => scrollTo({ top: 0, behavior: reduced() ? "auto" : "smooth" });
  document.body.append(top);
  addEventListener("scroll", () => top.classList.toggle("show", scrollY > 700), { passive: true });

  $("#theme-btn").onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    try { localStorage.setItem("tally.theme", next); } catch {}
  };
  const nav = $("#main-nav"), burger = $("#burger"), more = $(".more", nav);
  const closeAll = () => { nav.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); more.classList.remove("open"); $("button", more).setAttribute("aria-expanded", "false"); };
  burger.onclick = () => { const o = nav.classList.toggle("open"); burger.setAttribute("aria-expanded", String(o)); };
  $("button", more).onclick = (e) => { const o = more.classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", String(o)); e.stopPropagation(); };
  document.addEventListener("click", (e) => { if (!more.contains(e.target)) more.classList.remove("open"); if (!nav.contains(e.target) && !burger.contains(e.target)) nav.classList.remove("open"); });
  addEventListener("keydown", (e) => { if (e.key === "Escape") closeAll(); });
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) closeAll(); });
  window.__closeNav = closeAll;
}

function updateNav() {
  const here = norm(location.pathname);
  for (const a of document.querySelectorAll("#site-header nav a, #site-footer a")) {
    const on = a.getAttribute("href") === here && a.closest("nav");
    a.classList.toggle("active", !!on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  const more = $("#main-nav .more > button");
  if (more) more.classList.toggle("active", MORE.some(([h]) => h === here));
}
window.__tallyUpdateNav = updateNav;

// ---------- intervals belong to the page that started them ----------
const owned = new Map();
let owner = null;
const nativeSetInterval = window.setInterval.bind(window);
window.setInterval = (fn, ms, ...args) => {
  const id = nativeSetInterval(fn, ms, ...args);
  if (owner) { if (!owned.has(owner)) owned.set(owner, new Set()); owned.get(owner).add(id); }
  return id;
};
function stopOwned(key) { for (const id of owned.get(key) || []) clearInterval(id); owned.delete(key); }

// ---------- router ----------
const view = $("#view");
const kept = new Map(); // path -> detached route element of a keep-alive page (the contributor's running node)
const cache = new Map(); // path -> { t, text }
let current = null;
let seq = 0;
let progressTimer = null;

function progress(on) {
  const bar = $("#progress");
  if (!bar) return;
  clearTimeout(progressTimer);
  if (on) { bar.classList.add("on"); bar.style.width = "35%"; progressTimer = setTimeout(() => (bar.style.width = "70%"), 250); }
  else { bar.style.width = "100%"; progressTimer = setTimeout(() => { bar.classList.remove("on"); bar.style.width = "0"; }, 220); }
}

async function fetchPage(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.t < 30000) return hit.text;
  const res = await fetch(path, { headers: { "X-Requested-With": "tally-shell" } });
  const type = res.headers.get("content-type") || "";
  if (!type.includes("text/html")) throw new Error("not a page");
  const text = await res.text();
  cache.set(path, { t: Date.now(), text });
  return text;
}
function prefetch(path) { if (PAGES.has(path) && path !== current && !kept.has(path)) fetchPage(path).catch(() => {}); }

function leave(path) {
  if (!path) return;
  const route = $(`[data-route="${path}"]`, view);
  if (view.dataset.keep === "true" && route) { kept.set(path, route); route.remove(); } // keep the node alive, detached
  else { stopOwned(path); if (window.__tallyRoutes) delete window.__tallyRoutes[path]; }
}

function applyView(path, src) {
  view.className = src.className || "";
  view.dataset.script = src.dataset.script || "";
  view.dataset.keep = src.dataset.keep || "";
  let route = kept.get(path);
  if (route) kept.delete(path);
  else {
    route = document.createElement("div");
    route.className = "route page-enter";
    route.dataset.route = path;
    route.innerHTML = src.innerHTML;
    route.dataset.fresh = "1";
  }
  view.replaceChildren(route);
  registerRoute(path, route);
  return route;
}

// Page scripts look their own container up here, so a script that finishes loading after you have already moved
// on still talks to its own page and never to whatever page is on screen now.
function registerRoute(path, route) { (window.__tallyRoutes ||= {})[path] = route; }

async function runPageScript(path, route) {
  const src = view.dataset.script;
  if (!src || route.dataset.fresh !== "1") return; // a kept page already runs
  delete route.dataset.fresh;
  const keep = view.dataset.keep === "true";
  owner = path;
  try { await import(keep ? src : `${src}?v=${++seq}`); }
  catch (err) {
    if (current !== path) return; // you already moved on; nothing to report
    console.error(err);
    route.insertAdjacentHTML("afterbegin", `<div class="wrap"><div class="note bad" style="margin-bottom:1rem"><strong>This page could not finish loading.</strong> ${String(err && err.message ? err.message : err).replace(/[<>&]/g, "")}</div></div>`);
  } finally { owner = null; }
}

async function go(href, { push = true, y = 0 } = {}) {
  const u = new URL(href, location.href);
  const path = norm(u.pathname);
  if (path === current && push) { if (u.hash) document.getElementById(u.hash.slice(1))?.scrollIntoView(); return; }
  progress(true);
  let doc;
  try { doc = new DOMParser().parseFromString(await fetchPage(path), "text/html"); if (!$("#view", doc)) throw 0; }
  catch { progress(false); location.assign(u.href); return; }
  history.replaceState({ y: scrollY }, "");
  if (push) history.pushState({ y: 0 }, "", u.pathname + u.search + u.hash);
  const src = $("#view", doc);
  let route;
  const swap = () => {
    leave(current);
    current = path;
    document.title = doc.title;
    const d = $('meta[name="description"]', doc), cur = $('meta[name="description"]');
    if (d && cur) cur.content = d.content;
    route = applyView(path, src);
    updateNav();
    window.__closeNav?.();
    if (u.hash && document.getElementById(u.hash.slice(1))) document.getElementById(u.hash.slice(1)).scrollIntoView();
    else scrollTo(0, y);
  };
  if (document.startViewTransition && !reduced() && !go.vt) {
    go.vt = true;
    const t = document.startViewTransition(swap);
    t.ready.catch(() => {}); t.finished.catch(() => {});
    try { await t.updateCallbackDone; } catch {} finally { go.vt = false; }
  } else swap();
  view.focus({ preventScroll: true });
  await runPageScript(path, route);
  progress(false);
}

function internal(a) {
  if (!a || !a.href || a.target === "_blank" || a.hasAttribute("download")) return null;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin) return null;
  const path = norm(u.pathname);
  return PAGES.has(path) || u.pathname === "/log" ? { u, path } : null;
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest("a");
  const hit = internal(a);
  if (!hit) return;
  if (hit.path === current && hit.u.hash) return; // in-page anchor: let the browser scroll
  e.preventDefault();
  go(hit.u.href);
});
for (const ev of ["pointerover", "focusin", "touchstart"]) {
  document.addEventListener(ev, (e) => { const hit = internal(e.target.closest?.("a")); if (hit) prefetch(hit.path); }, { passive: true });
}
addEventListener("popstate", (e) => { go(location.href, { push: false, y: (e.state && e.state.y) || 0 }); });
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

// ---------- boot ----------
buildChrome();
(async function boot() {
  current = norm(location.pathname);
  updateNav();
  const route = document.createElement("div");
  route.className = "route";
  route.dataset.route = current;
  route.dataset.fresh = "1";
  route.append(...view.childNodes);
  view.append(route);
  registerRoute(current, route);
  if (location.hash && document.getElementById(location.hash.slice(1))) document.getElementById(location.hash.slice(1)).scrollIntoView();
  await runPageScript(current, route);
})();
