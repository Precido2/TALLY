import test from "node:test";
import assert from "node:assert/strict";
import {
  ruleMergedIntoAllowlistedRepo,
  ruleCiGreen,
  ruleApprovedByReviewer,
  ruleMinChangedLines,
  ruleNotDuplicateDiff,
  rulePriceFromCard,
  ruleDailyCap,
  ruleTotalCap,
  evaluate,
  ckbToShannons,
} from "./rules.js";

const config = {
  repos: ["acme/site"],
  defaultBranch: "main",
  reviewers: ["alice", "bob"],
  priceCard: { XS: 1, S: 2, M: 5, L: 10 },
  minChangedLines: 10,
  dailyCapPerContributor: 20,
  totalCapPerChannel: 400,
  vetoWindowMinutes: 0,
};

const pr = {
  repo: "acme/site",
  number: 7,
  author: "carol",
  merged: true,
  baseRef: "main",
  createdAt: "2026-12-17T10:00:00Z",
};

const greenCi = {
  checkRuns: [{ name: "test", status: "completed", conclusion: "success" }],
  status: { state: "pending", totalCount: 0 },
};

const goodInput = () => ({
  pr,
  ci: greenCi,
  reviews: [{ login: "alice", state: "APPROVED" }],
  diffHash: "aaa111",
  changedLines: 42,
  priceCandidates: [{ label: "S", addedAt: "2026-12-16T09:00:00Z", addedBy: "alice", source: "issue #3" }],
  paidDiffHashes: [],
  paidTodayShannons: 0,
  totalPaidShannons: 0,
});

// Rule 1
test("rule 1: merged PR into allowlisted repo default branch passes", () => {
  assert.equal(ruleMergedIntoAllowlistedRepo(pr, config).ok, true);
});
test("rule 1: unmerged PR fails", () => {
  assert.equal(ruleMergedIntoAllowlistedRepo({ ...pr, merged: false }, config).ok, false);
});
test("rule 1: repo not on the allowlist fails", () => {
  assert.equal(ruleMergedIntoAllowlistedRepo({ ...pr, repo: "evil/repo" }, config).ok, false);
});
test("rule 1: PR merged into a non-default branch fails", () => {
  assert.equal(ruleMergedIntoAllowlistedRepo({ ...pr, baseRef: "develop" }, config).ok, false);
});

// Rule 2
test("rule 2: all checks green passes", () => {
  assert.equal(ruleCiGreen(greenCi).ok, true);
});
test("rule 2: a failing check fails", () => {
  const ci = { checkRuns: [{ name: "test", status: "completed", conclusion: "failure" }], status: null };
  const r = ruleCiGreen(ci);
  assert.equal(r.ok, false);
  assert.match(r.detail, /test/);
});
test("rule 2: a running check is reported as pending, not failed", () => {
  const ci = { checkRuns: [{ name: "test", status: "in_progress", conclusion: null }], status: null };
  const r = ruleCiGreen(ci);
  assert.equal(r.ok, false);
  assert.equal(r.pending, true);
});
test("rule 2: no checks at all fails", () => {
  assert.equal(ruleCiGreen({ checkRuns: [], status: { state: "pending", totalCount: 0 } }).ok, false);
});
test("rule 2: skipped and neutral checks count as green", () => {
  const ci = {
    checkRuns: [
      { name: "a", status: "completed", conclusion: "success" },
      { name: "b", status: "completed", conclusion: "skipped" },
      { name: "c", status: "completed", conclusion: "neutral" },
    ],
    status: null,
  };
  assert.equal(ruleCiGreen(ci).ok, true);
});
test("rule 2: a failing legacy commit status fails", () => {
  const ci = { checkRuns: greenCi.checkRuns, status: { state: "failure", totalCount: 1 } };
  assert.equal(ruleCiGreen(ci).ok, false);
});

// Rule 3
test("rule 3: approval from a team reviewer passes", () => {
  assert.equal(ruleApprovedByReviewer([{ login: "alice", state: "APPROVED" }], "carol", config).ok, true);
});
test("rule 3: self-approval by the author fails", () => {
  const r = ruleApprovedByReviewer([{ login: "carol", state: "APPROVED" }], "carol", config);
  assert.equal(r.ok, false);
});
test("rule 3: approval from someone not on the reviewer list fails", () => {
  assert.equal(ruleApprovedByReviewer([{ login: "mallory", state: "APPROVED" }], "carol", config).ok, false);
});
test("rule 3: a later changes-requested from the same reviewer cancels the approval", () => {
  const reviews = [
    { login: "alice", state: "APPROVED" },
    { login: "alice", state: "CHANGES_REQUESTED" },
  ];
  assert.equal(ruleApprovedByReviewer(reviews, "carol", config).ok, false);
});
test("rule 3: a dismissed approval does not count", () => {
  const reviews = [
    { login: "alice", state: "APPROVED" },
    { login: "alice", state: "DISMISSED" },
  ];
  assert.equal(ruleApprovedByReviewer(reviews, "carol", config).ok, false);
});
test("rule 3: a comment after an approval does not cancel it", () => {
  const reviews = [
    { login: "alice", state: "APPROVED" },
    { login: "alice", state: "COMMENTED" },
  ];
  assert.equal(ruleApprovedByReviewer(reviews, "carol", config).ok, true);
});
test("rule 3: reviewer names are case-insensitive", () => {
  assert.equal(ruleApprovedByReviewer([{ login: "Alice", state: "APPROVED" }], "carol", config).ok, true);
});

// Rule 4a
test("rule 4a: enough changed lines passes", () => {
  assert.equal(ruleMinChangedLines(10, config).ok, true);
});
test("rule 4a: too few changed lines fails", () => {
  assert.equal(ruleMinChangedLines(9, config).ok, false);
});

// Rule 4b
test("rule 4b: a new diff passes", () => {
  assert.equal(ruleNotDuplicateDiff("bbb", [{ diffHash: "aaa", repo: "acme/site", prNumber: 1 }]).ok, true);
});
test("rule 4b: the same diff as a paid PR fails", () => {
  const r = ruleNotDuplicateDiff("aaa", [{ diffHash: "aaa", repo: "acme/site", prNumber: 1 }]);
  assert.equal(r.ok, false);
  assert.match(r.detail, /#1/);
});

// Rule 5
test("rule 5: a label set before the PR was opened passes and sets the price", () => {
  const r = rulePriceFromCard(goodInput().priceCandidates, config, pr.createdAt);
  assert.equal(r.ok, true);
  assert.equal(r.label, "S");
  assert.equal(r.amount, ckbToShannons(2));
});
test("rule 5: a label set after the work started is ignored", () => {
  const c = [{ label: "L", addedAt: "2026-12-17T11:00:00Z", addedBy: "alice", source: "pr" }];
  assert.equal(rulePriceFromCard(c, config, pr.createdAt).ok, false);
});
test("rule 5: a label set by a non-team member is ignored", () => {
  const c = [{ label: "L", addedAt: "2026-12-16T09:00:00Z", addedBy: "carol", source: "pr" }];
  assert.equal(rulePriceFromCard(c, config, pr.createdAt).ok, false);
});
test("rule 5: labels other than XS/S/M/L are ignored", () => {
  const c = [{ label: "bug", addedAt: "2026-12-16T09:00:00Z", addedBy: "alice", source: "pr" }];
  assert.equal(rulePriceFromCard(c, config, pr.createdAt).ok, false);
});
test("rule 5: two different size labels set before work start is a conflict", () => {
  const c = [
    { label: "S", addedAt: "2026-12-16T09:00:00Z", addedBy: "alice", source: "issue #3" },
    { label: "L", addedAt: "2026-12-16T09:30:00Z", addedBy: "bob", source: "pr" },
  ];
  const r = rulePriceFromCard(c, config, pr.createdAt);
  assert.equal(r.ok, false);
  assert.match(r.detail, /conflicting/);
});
test("rule 5: a label added at the exact moment the PR opened counts (not after)", () => {
  const c = [{ label: "XS", addedAt: pr.createdAt, addedBy: "alice", source: "pr" }];
  assert.equal(rulePriceFromCard(c, config, pr.createdAt).ok, true);
});

// Rule 6a / 6b
test("rule 6a: within the daily cap passes", () => {
  assert.equal(ruleDailyCap(ckbToShannons(5), ckbToShannons(15), config).ok, true);
});
test("rule 6a: exceeding the daily cap fails", () => {
  assert.equal(ruleDailyCap(ckbToShannons(5), ckbToShannons(16), config).ok, false);
});
test("rule 6b: within the channel cap passes", () => {
  assert.equal(ruleTotalCap(ckbToShannons(10), ckbToShannons(390), config).ok, true);
});
test("rule 6b: exceeding the channel cap fails", () => {
  assert.equal(ruleTotalCap(ckbToShannons(10), ckbToShannons(391), config).ok, false);
});

// Whole engine
test("evaluate: a fully valid PR passes with the price card amount", () => {
  const r = evaluate(goodInput(), config);
  assert.equal(r.passed, true);
  assert.equal(r.amount, ckbToShannons(2));
  assert.equal(r.label, "S");
  assert.equal(r.checks.length, 8);
  assert.equal(r.pendingCi, false);
});

test("evaluate: one failing rule rejects the whole PR", () => {
  const input = goodInput();
  input.reviews = [{ login: "carol", state: "APPROVED" }];
  const r = evaluate(input, config);
  assert.equal(r.passed, false);
  assert.equal(r.checks.find((c) => c.rule === "approved_by_team_reviewer").ok, false);
  assert.equal(r.checks.filter((c) => !c.ok).length, 1);
});

test("evaluate: pending CI is flagged so the engine can wait instead of rejecting", () => {
  const input = goodInput();
  input.ci = { checkRuns: [{ name: "test", status: "queued", conclusion: null }], status: null };
  const r = evaluate(input, config);
  assert.equal(r.passed, false);
  assert.equal(r.pendingCi, true);
});
