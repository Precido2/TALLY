// Home page: animated example decision and live stats from the public log.
import { api, ckb } from "/js/common.js";

const root = window.__tallyRoutes && window.__tallyRoutes["/"];
const q = (s) => root.querySelector(s);
const items = [...root.querySelectorAll("#receipt li")];
const foot = q("#receipt-foot");
const state = q("#receipt-state");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

function finish() {
  items.forEach((li) => li.classList.add("done"));
  foot.classList.add("paid");
  state.textContent = "Paid in 333 ms";
}
function cycle() {
  if (!foot.isConnected) return;
  items.forEach((li) => li.classList.remove("done"));
  foot.classList.remove("paid");
  state.textContent = "Checking the rules…";
  items.forEach((li, i) => setTimeout(() => foot.isConnected && li.classList.add("done"), 500 + i * 520));
  setTimeout(() => foot.isConnected && (foot.classList.add("paid"), (state.textContent = "Paid in 333 ms")), 500 + items.length * 520 + 250);
  setTimeout(cycle, 500 + items.length * 520 + 4500);
}
if (still) finish(); else cycle();

(async () => {
  try {
    const { entries } = await api("/api/log");
    let paid = 0, sum = 0, rejected = 0;
    for (const e of entries) {
      const d = e.data || {};
      if (e.type === "payout") { paid++; sum += Number(d.amount_ckb) || 0; }
      else if (e.type === "evaluation" && !d.passed) rejected++;
    }
    if (!paid && !rejected) return;
    q("#home-stats").innerHTML = [["Payments sent", paid, "over Fiber, no per-payment on-chain fee"], ["Paid out", ckb(sum) + " CKB", "testnet CKB"], ["PRs turned down", rejected, "each with the failing rule logged"]]
      .map(([l, v, s]) => `<div class="stat"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s}</div></div>`).join("");
    q("#live-stats").hidden = false;
  } catch { /* the log is optional on the home page */ }
})();
