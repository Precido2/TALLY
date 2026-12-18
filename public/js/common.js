// Small shared helpers for the Tally pages.

export async function api(path, { method = "GET", body, admin = false } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (admin) headers["x-admin-token"] = adminToken();
  let res;
  try {
    res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (err) {
    throw new Error("Could not reach the Tally server. Is it running?");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error((data && data.error) || `Request failed (HTTP ${res.status})`);
  return data;
}

export const adminToken = () => sessionStorage.getItem("tally.admin") || "";
export const setAdminToken = (t) => (t ? sessionStorage.setItem("tally.admin", t) : sessionStorage.removeItem("tally.admin"));

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function ckb(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "–";
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function shortHash(h, n = 10) {
  if (!h) return "–";
  return h.length > n * 2 + 1 ? `${h.slice(0, n)}…${h.slice(-4)}` : h;
}

export function fmtTime(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function timeAgo(iso) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const NAV = [["/how-to-use", "How to use"], ["/simulator", "Simulator"], ["/team", "Team"], ["/contributor", "Contributor"], ["/activity", "Activity"], ["/verify", "Verify log"]];
const MORE = [["/pricing", "Price card"], ["/faq", "FAQ"], ["/self-host", "Self-host guide"], ["/api/health", "API health"]];

// Builds the shared nav and footer links on every page, and marks the current page.
export function highlightNav() {
  const path = location.pathname === "/log" ? "/verify" : location.pathname;
  const nav = document.querySelector("nav.top");
  if (nav) {
    nav.setAttribute("aria-label", "Main");
    nav.innerHTML = NAV.map(([h, t]) => `<a href="${h}"${h === path ? ' class="active" aria-current="page"' : ""}>${t}</a>`).join("");
  }
  const foot = document.querySelector("footer.site .wrap");
  if (foot) {
    foot.innerHTML = `<span>Tally on Fiber testnet. Rules decide, not AI.</span><span class="foot-links">${MORE.map(([h, t]) => `<a href="${h}">${t}</a>`).join("")}</span>`;
  }
}

// Renders a friendly error box inside a container element.
export function showError(el, err) {
  el.innerHTML = `<div class="note bad"><strong>Something went wrong.</strong> ${esc(err && err.message ? err.message : String(err))}</div>`;
}
