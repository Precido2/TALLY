// The Tally rules engine. Rules decide, not AI.
// Every rule is a small pure function that returns { ok, detail }.
// Nothing here talks to the network: the engine feeds it data fetched from GitHub and the database.

export const SIZE_LABELS = ["XS", "S", "M", "L"];
export const CKB = 100_000_000; // 1 CKB in shannons

export function ckbToShannons(ckb) {
  return Math.round(Number(ckb) * CKB);
}

export function shannonsToCkb(shannons) {
  return Number(shannons) / CKB;
}

const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

// Rule 1: the PR was merged into the default branch of an allowlisted repo.
export function ruleMergedIntoAllowlistedRepo(pr, config) {
  if (!pr.merged) return { ok: false, detail: "PR is not merged" };
  if (!config.repos.some((r) => same(r, pr.repo))) {
    return { ok: false, detail: `repo ${pr.repo} is not on the allowlist` };
  }
  if (pr.baseRef !== config.defaultBranch) {
    return { ok: false, detail: `PR was merged into ${pr.baseRef}, not the default branch ${config.defaultBranch}` };
  }
  return { ok: true, detail: `merged into ${pr.repo}@${pr.baseRef}` };
}

// Rule 2: continuous-integration checks on the merge commit are green.
// ci = { checkRuns: [{ name, status, conclusion }], status: { state, totalCount } }
export function ruleCiGreen(ci) {
  const runs = ci.checkRuns || [];
  const status = ci.status || { state: "pending", totalCount: 0 };
  const running = runs.filter((r) => r.status !== "completed").map((r) => r.name);
  if (running.length > 0) {
    return { ok: false, pending: true, detail: `CI still running on the merge commit: ${running.join(", ")}` };
  }
  if (runs.length === 0 && status.totalCount === 0) {
    return { ok: false, detail: "no CI checks found on the merge commit" };
  }
  if (status.totalCount > 0 && status.state === "pending") {
    return { ok: false, pending: true, detail: "commit status checks still running on the merge commit" };
  }
  const good = ["success", "neutral", "skipped"];
  const bad = runs.filter((r) => !good.includes(r.conclusion)).map((r) => `${r.name} (${r.conclusion || "no conclusion"})`);
  if (status.totalCount > 0 && status.state !== "success") bad.push(`commit status (${status.state})`);
  if (bad.length > 0) return { ok: false, detail: `CI not green on the merge commit: ${bad.join(", ")}` };
  return { ok: true, detail: `${runs.length} check(s) green on the merge commit` };
}

// Rule 3: at least one approving review from a different person than the author,
// and that reviewer is on the team's reviewer list.
// reviews = [{ login, state }] in the order GitHub returns them (oldest first).
export function ruleApprovedByReviewer(reviews, author, config) {
  const latest = new Map();
  for (const r of reviews) {
    if (!r.login) continue;
    // A plain COMMENTED review does not clear an earlier approval or change request.
    if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED") {
      latest.set(r.login.toLowerCase(), { login: r.login, state: r.state });
    }
  }
  const approvers = [...latest.values()].filter((r) => r.state === "APPROVED");
  const others = approvers.filter((r) => !same(r.login, author));
  if (others.length === 0) {
    if (approvers.length > 0) return { ok: false, detail: "only the PR author approved their own PR" };
    return { ok: false, detail: "no approving review from anyone other than the author" };
  }
  const team = others.filter((r) => config.reviewers.some((x) => same(x, r.login)));
  if (team.length === 0) {
    return { ok: false, detail: `approved by ${others.map((r) => "@" + r.login).join(", ")}, who is not on the team reviewer list` };
  }
  return { ok: true, detail: `approved by ${team.map((r) => "@" + r.login).join(", ")} (team reviewer)` };
}

// Rule 4a: the PR touches at least N changed lines.
export function ruleMinChangedLines(changedLines, config) {
  if (!(changedLines >= config.minChangedLines)) {
    return { ok: false, detail: `${changedLines} changed lines is below the minimum of ${config.minChangedLines}` };
  }
  return { ok: true, detail: `${changedLines} changed lines (minimum ${config.minChangedLines})` };
}

// Rule 4b: the PR is not a duplicate of a PR already paid (same diff hash).
export function ruleNotDuplicateDiff(diffHash, paidDiffHashes) {
  if (!diffHash) return { ok: false, detail: "could not compute the diff hash" };
  const hit = paidDiffHashes.find((d) => d.diffHash === diffHash);
  if (hit) return { ok: false, detail: `same diff as already-paid ${hit.repo}#${hit.prNumber}` };
  return { ok: true, detail: `diff hash ${diffHash.slice(0, 12)}… is new` };
}

// Rule 5: the price comes from the price card by size label (XS/S/M/L),
// which a maintainer set BEFORE the work started. Labels added after merge, after the PR
// was opened, or by someone outside the team are ignored.
// candidates = [{ label, addedAt, addedBy, source }] from the PR and the issues it closes.
export function rulePriceFromCard(candidates, config, workStartedAt) {
  const team = (x) => config.reviewers.some((r) => same(r, x));
  const valid = candidates.filter(
    (c) => SIZE_LABELS.includes(c.label) && team(c.addedBy) && Date.parse(c.addedAt) <= Date.parse(workStartedAt),
  );
  const labels = [...new Set(valid.map((c) => c.label))];
  if (labels.length === 0) {
    return { ok: false, detail: "no size label (XS/S/M/L) was set by a team member before the work started" };
  }
  if (labels.length > 1) {
    return { ok: false, detail: `conflicting size labels set before work started: ${labels.join(", ")}` };
  }
  const label = labels[0];
  const ckb = Number(config.priceCard[label]);
  if (!(ckb > 0)) return { ok: false, detail: `price card has no price for size ${label}` };
  const c = valid.find((x) => x.label === label);
  return {
    ok: true,
    label,
    amount: ckbToShannons(ckb),
    detail: `size ${label} = ${ckb} CKB (label set by @${c.addedBy} on ${c.source} before the PR was opened)`,
  };
}

// Rule 6a: daily cap per contributor is not exceeded.
export function ruleDailyCap(amount, paidTodayShannons, config) {
  const cap = ckbToShannons(config.dailyCapPerContributor);
  if (paidTodayShannons + amount > cap) {
    return { ok: false, detail: `daily cap: ${shannonsToCkb(paidTodayShannons)} + ${shannonsToCkb(amount)} CKB would exceed ${config.dailyCapPerContributor} CKB` };
  }
  return { ok: true, detail: `${shannonsToCkb(paidTodayShannons + amount)} of ${config.dailyCapPerContributor} CKB paid to this contributor today` };
}

// Rule 6b: total cap per channel is not exceeded.
export function ruleTotalCap(amount, totalPaidShannons, config) {
  const cap = ckbToShannons(config.totalCapPerChannel);
  if (totalPaidShannons + amount > cap) {
    return { ok: false, detail: `channel cap: ${shannonsToCkb(totalPaidShannons)} + ${shannonsToCkb(amount)} CKB would exceed ${config.totalCapPerChannel} CKB` };
  }
  return { ok: true, detail: `${shannonsToCkb(totalPaidShannons + amount)} of ${config.totalCapPerChannel} CKB of the channel cap used` };
}

// Runs every rule and returns the full verdict.
// input = { pr, ci, reviews, diffHash, changedLines, priceCandidates, paidDiffHashes, paidTodayShannons, totalPaidShannons }
export function evaluate(input, config) {
  const { pr } = input;
  const price = rulePriceFromCard(input.priceCandidates, config, pr.createdAt);
  const checks = [
    { rule: "merged_into_allowlisted_repo", ...ruleMergedIntoAllowlistedRepo(pr, config) },
    { rule: "ci_green_on_merge_commit", ...ruleCiGreen(input.ci) },
    { rule: "approved_by_team_reviewer", ...ruleApprovedByReviewer(input.reviews, pr.author, config) },
    { rule: "min_changed_lines", ...ruleMinChangedLines(input.changedLines, config) },
    { rule: "not_duplicate_diff", ...ruleNotDuplicateDiff(input.diffHash, input.paidDiffHashes) },
    { rule: "price_from_card_before_work", ...price },
    { rule: "daily_cap", ...ruleDailyCap(price.amount || 0, input.paidTodayShannons, config) },
    { rule: "total_cap", ...ruleTotalCap(price.amount || 0, input.totalPaidShannons, config) },
  ];
  const pendingCi = checks.some((c) => c.pending);
  const passed = checks.every((c) => c.ok);
  return {
    passed,
    pendingCi,
    checks,
    amount: price.amount || null,
    label: price.label || null,
  };
}
