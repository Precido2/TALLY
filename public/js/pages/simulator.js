import { highlightNav } from "/js/common.js";
highlightNav();
const $ = (id) => document.getElementById(id);
let cfg = { priceCard: { XS: 1, S: 2, M: 5, L: 10 }, minChangedLines: 10, dailyCapPerContributor: 50, totalCapPerChannel: 400 };
function run() {
  const v = (id) => $(id).value;
  const size = v("label"), amount = cfg.priceCard[size];
  const hasSize = size && size !== "two";
  const R = [];
  R.push(["merged_into_allowlisted_repo", v("merged") === "1", v("merged") === "1" ? "Merged into the default branch of an allowlisted repo." : "Only PRs merged into an allowlisted repo's default branch are paid."]);
  R.push(["ci_green_on_merge_commit", v("ci") === "ok", { ok: "All checks passed on the merge commit.", fail: "A check failed on the merge commit.", none: "There are no checks. Add the CI workflow." }[v("ci")]]);
  R.push(["approved_by_team_reviewer", v("rev") === "ok", { ok: "Approved by a team reviewer other than the author.", self: "Authors cannot approve their own PR.", outside: "The approver is not on the team reviewer list.", none: "No approving review yet." }[v("rev")]]);
  const lines = Number(v("lines")), dup = $("dup").checked;
  R.push(["min_changed_lines", lines >= cfg.minChangedLines, `${lines} lines changed, minimum is ${cfg.minChangedLines}.`]);
  R.push(["not_duplicate_diff", !dup, dup ? "This diff matches a PR that was already paid." : "The diff is new."]);
  const labelOk = hasSize && v("when") === "ok";
  R.push(["price_from_card_before_work", labelOk, !hasSize ? (size === "two" ? "Two different size labels conflict." : "Add one size label (XS, S, M or L) before work starts.") : v("when") === "ok" ? `Label ${size} was set in time: ${amount} CKB.` : "Labels added after the PR opened or by outsiders are ignored."]);
  const today = Number(v("today")), total = Number(v("total"));
  const capOk = hasSize && today + amount <= cfg.dailyCapPerContributor && total + amount <= cfg.totalCapPerChannel;
  R.push(["daily_cap / total_cap", hasSize ? capOk : false, !hasSize ? "No price, so caps cannot be checked." : capOk ? `Within the daily cap of ${cfg.dailyCapPerContributor} and channel cap of ${cfg.totalCapPerChannel} CKB.` : "This payout would pass a cap."]);
  const pass = R.every((r) => r[1]);
  $("v").innerHTML = pass ? `<div class="verdict pass"><div class="big">${amount} CKB</div><div>All rules pass. This PR would be paid within seconds of the merge.</div></div>` : `<div class="verdict fail"><div class="big">Not paid</div><div>${R.filter((r) => !r[1]).length} rule(s) fail. Fix them before merging.</div></div>`;
  $("rules").innerHTML = R.map((r) => `<li><span class="mark ${r[1] ? "ok" : "bad"}">${r[1] ? "✓" : "✗"}</span><span><span class="rule">${r[0]}</span><br>${r[2]}</span></li>`).join("");
}
fetch("/api/config").then((r) => r.json()).then((d) => { cfg = { ...cfg, ...d.config }; $("src").textContent = "Using this team's live price card and caps."; run(); }).catch(() => { $("src").textContent = "Server not reachable. Using the default price card and caps."; });
$("f").addEventListener("input", run);
run();
