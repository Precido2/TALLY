import { highlightNav } from "/js/common.js";
highlightNav();
const $ = (id) => document.getElementById(id);
const sizes = ["XS", "S", "M", "L"], hint = { XS: "typo or tiny fix", S: "small change", M: "feature or bigger fix", L: "large piece of work" };
let cfg = { priceCard: { XS: 1, S: 2, M: 5, L: 10 }, dailyCapPerContributor: 50, totalCapPerChannel: 400, channelFundingCkb: 500 };
function draw() {
  $("cards").innerHTML = sizes.map((s) => `<div class="stat"><div class="label">${s}</div><div class="value">${cfg.priceCard[s]} CKB</div><div class="sub">${hint[s]}</div></div>`).join("");
  $("counts").innerHTML = sizes.map((s) => `<div class="field-group"><label class="field" for="c${s}">${s} PRs per month</label><input id="c${s}" type="number" min="0" value="${{ XS: 4, S: 6, M: 3, L: 1 }[s]}"></div>`).join("");
  $("counts").addEventListener("input", calc); calc();
}
function calc() {
  const total = sizes.reduce((a, s) => a + Number($("c" + s).value || 0) * cfg.priceCard[s], 0);
  const n = sizes.reduce((a, s) => a + Number($("c" + s).value || 0), 0);
  const per = Math.floor(cfg.totalCapPerChannel / Math.max(total, 1) * 10) / 10;
  $("out").innerHTML = `<div class="grid three"><div class="stat"><div class="label">Spend per month</div><div class="value">${total} CKB</div><div class="sub">${n} merged PRs</div></div><div class="stat"><div class="label">Channel cap</div><div class="value">${cfg.totalCapPerChannel} CKB</div><div class="sub">from ${cfg.channelFundingCkb} CKB funding</div></div><div class="stat"><div class="label">Channel lasts</div><div class="value">${total ? per + " mo" : "–"}</div><div class="sub">at this pace</div></div></div>${total > cfg.totalCapPerChannel ? '<div class="note warn" style="margin-top:1rem">This pace passes the channel cap in under a month. Raise the cap or fund more.</div>' : ""}`;
}
fetch("/api/config").then((r) => r.json()).then((d) => { cfg = { ...cfg, ...d.config }; }).catch(() => {}).finally(draw);
