import { highlightNav, api, esc, ckb, fmtTime, showError } from "/js/common.js";
highlightNav();
const $ = (id) => document.getElementById(id);
let items = [], filter = "all";
function draw() {
  const rows = items.filter((i) => filter === "all" || i.kind === filter);
  $("feed").innerHTML = rows.length ? rows.map((i) => `<li><span class="muted small">${esc(fmtTime(i.ts))}</span><span>${i.html}</span><span class="hash">#${i.seq}</span></li>`).join("") : `<li><div class="empty" style="grid-column:1/-1">${items.length ? "Nothing matches this filter." : "No PRs judged yet. Merge a labeled PR and it will show up here."}</div></li>`;
}
document.getElementById("flt").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  filter = b.dataset.f;
  for (const x of document.querySelectorAll("#flt button")) x.setAttribute("aria-selected", x === b);
  draw();
});
try {
  const { entries } = await api("/api/log");
  let paid = 0, rej = 0, sum = 0;
  for (const e of entries.slice().reverse()) {
    const d = e.data || {};
    if (e.type === "payout") { paid++; sum += Number(d.amount_ckb) || 0; items.push({ ...e, kind: "paid", html: `<span class="badge ok">paid</span> <strong>${ckb(d.amount_ckb)} CKB</strong> to @${esc(d.to)} for ${esc(d.repo)}#${d.pr}${d.duration_ms != null ? ` <span class="muted small">in ${d.duration_ms} ms</span>` : ""}` }); }
    else if (e.type === "evaluation" && !d.passed) { rej++; const bad = (d.checks || []).find((c) => !c.ok); items.push({ ...e, kind: "rejected", html: `<span class="badge bad">rejected</span> ${esc(d.repo)}#${d.pr} by @${esc(d.author)}${bad ? ` <span class="muted small">${esc(bad.rule)}: ${esc(bad.detail)}</span>` : ""}` }); }
    else if (e.type === "payout_failed") items.push({ ...e, kind: "rejected", html: `<span class="badge warn">failed</span> payout to @${esc(d.to)}: ${esc(d.error || "unknown error")}` });
  }
  $("stats").innerHTML = [["Payments sent", paid], ["Paid out", ckb(sum) + " CKB"], ["PRs rejected", rej]].map(([l, v]) => `<div class="stat"><div class="label">${l}</div><div class="value">${v}</div></div>`).join("");
  draw();
} catch (err) { showError($("feed"), err); }
