// Integration tests for the engine: a fake GitHub client and a fake Fiber RPC feed the real
// rules, the real hash-chained log and the real payout state machine. Nothing here is production data.
import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "./store.js";
import { Engine } from "./engine.js";
import { validateConfig, DEFAULT_CONFIG } from "./config.js";
import { verifyChain } from "./chain.js";

const HASH_A = "0x" + "aa".repeat(32);
const HASH_B = "0x" + "bb".repeat(32);

function fakeInvoice(amount, n) {
  return { payment_hash: "0x" + String(n).padStart(64, "0"), invoice: `fibt${amount}1qqqqqqqqqqqqqqq${n}`, amount, size: "S" };
}

class FakeGitHub {
  constructor(prs) {
    this.prs = prs; // { "repo#n": {...} }
    this.token = "test";
  }
  key(repo, n) {
    return `${repo}#${n}`;
  }
  async getPull(repo, n) {
    return this.prs[this.key(repo, n)].pull;
  }
  async getReviews(repo, n) {
    return this.prs[this.key(repo, n)].reviews || [];
  }
  async getCi(repo, sha) {
    // The engine asks for CI on the merge commit SHA; find the PR that was merged with it.
    const p = Object.values(this.prs).find((x) => x.pull.repo === repo && x.pull.mergeCommitSha === sha);
    return (p && p.ci) || { checkRuns: [], status: { state: "pending", totalCount: 0 } };
  }
  async getDiffHash(repo, n) {
    return this.prs[this.key(repo, n)].diffHash;
  }
  async getLabelEvents(repo, n, source) {
    if (source.startsWith("issue")) {
      const p = Object.values(this.prs).find((x) => x.issueNumber === n);
      return (p && p.issueLabelEvents) || [];
    }
    const p = this.prs[this.key(repo, n)];
    return (p && p.prLabelEvents) || [];
  }
  async getIssue(repo, n) {
    const p = Object.values(this.prs).find((x) => (x.issueLabels || []).length && x.issueNumber === n);
    return { number: n, labels: p ? p.issueLabels : [] };
  }
  async listRecentlyClosedPulls() {
    return Object.values(this.prs).map((p) => ({ number: p.pull.number, merged: p.pull.merged }));
  }
}

class FakeFiber {
  constructor() {
    this.channels = [];
    this.sent = [];
    this.failNext = false;
    this.noRoute = false;
  }
  async listChannels() {
    return this.channels;
  }
  async openChannel({ pubkey }) {
    this.channels.push({ channel_id: "0x" + "11".repeat(32), pubkey, state: { state_name: "NegotiatingFunding" }, local_balance: "0x0", remote_balance: "0x0" });
  }
  addReadyChannel(pubkey) {
    this.channels.push({ channel_id: "0x" + "22".repeat(32), pubkey, state: { state_name: "ChannelReady" }, local_balance: "0xba43b7400", remote_balance: "0x0", channel_outpoint: "0x" + "33".repeat(32) + "00000000" });
  }
  async sendPayment({ invoice }) {
    if (this.noRoute) throw new Error("send_payment: Send payment error: Failed to build route, Insufficient balance: max outbound liquidity 0 is insufficient");
    this.sent.push(invoice);
    if (this.failNext) {
      this.failNext = false;
      return { payment_hash: HASH_A, status: "Failed", fee: "0x0", failed_error: "no route" };
    }
    return { payment_hash: HASH_B, status: "Success", fee: "0x0" };
  }
  async getPayment() {
    return { status: "Success", fee: "0x0" };
  }
}

function makePr(overrides = {}) {
  return {
    pull: {
      repo: "acme/site",
      number: 7,
      author: "carol",
      title: "Add a feature",
      url: "https://github.com/acme/site/pull/7",
      merged: true,
      mergedAt: new Date(Date.now() - 30_000).toISOString(),
      mergeCommitSha: "abc123",
      baseRef: "main",
      createdAt: "2026-12-17T09:00:00Z",
      changedLines: 42,
      labels: [],
      body: "Closes #3",
    },
    reviews: [{ login: "alice", state: "APPROVED" }],
    ci: { checkRuns: [{ name: "test", status: "completed", conclusion: "success" }], status: { state: "pending", totalCount: 0 } },
    diffHash: "diff-1",
    issueLabels: ["S"],
    issueNumber: 3,
    issueLabelEvents: [{ label: "S", addedAt: "2026-12-16T08:00:00Z", addedBy: "alice", source: "issue #3" }],
    ...overrides,
  };
}

function setup({ config = {}, prs = [makePr()] } = {}) {
  const store = new Store(":memory:");
  const validated = validateConfig({ ...DEFAULT_CONFIG, repos: ["acme/site"], reviewers: ["alice", "bob"], ...config });
  assert.equal(validated.ok, true, validated.errors.join("; "));
  store.setKv("config", validated.config);
  const github = new FakeGitHub(Object.fromEntries(prs.map((p) => [`${p.pull.repo}#${p.pull.number}`, p])));
  const fiber = new FakeFiber();
  const engine = new Engine({ store, github, fiber, getConfig: () => store.getKv("config"), balanceOf: async () => 200 * 1e8 });
  return { store, github, fiber, engine };
}

function addContributor(store, fiber, { login = "carol", pubkey = "02" + "cd".repeat(32), amount = 200000000, invoices = 3 } = {}) {
  store.setContributor(login, pubkey, "ckt1test", { code_hash: "0x00", hash_type: "type", args: "0x01" });
  for (let i = 0; i < invoices; i++) store.addInvoice({ pubkey, login, ...fakeInvoice(amount, i + 1) });
  fiber.addReadyChannel(pubkey);
}

test("approved PR is logged and paid over the fake Fiber RPC", async () => {
  const { store, fiber, engine } = setup();
  addContributor(store, fiber);
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "paid");
  const payouts = store.listPayouts();
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0].status, "paid");
  assert.equal(payouts[0].amount, 200000000);
  assert.equal(fiber.sent.length, 1);
  assert.match(fiber.sent[0], /^fibt2000000001/);
  const log = store.getLog();
  assert.deepEqual(log.map((e) => e.type), ["evaluation", "payout_scheduled", "payout"]);
  assert.equal(log[0].data.passed, true);
  assert.equal(log[0].data.checks.length, 8);
  assert.equal(verifyChain(log).ok, true);
  assert.equal(store.getPr("acme/site", 7).status, "paid");
});

test("a PR without a team approval is rejected, logged with reasons, and not paid", async () => {
  const { store, fiber, engine } = setup({ prs: [makePr({ reviews: [{ login: "carol", state: "APPROVED" }] })] });
  addContributor(store, fiber);
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "rejected");
  assert.equal(store.listPayouts().length, 0);
  assert.equal(fiber.sent.length, 0);
  const log = store.getLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].data.passed, false);
  const failed = log[0].data.checks.filter((c) => !c.ok);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].rule, "approved_by_team_reviewer");
  assert.equal(store.getPr("acme/site", 7).status, "rejected");
});

test("pending CI defers the evaluation without writing a decision", async () => {
  const { store, engine } = setup({ prs: [makePr({ ci: { checkRuns: [{ name: "test", status: "in_progress", conclusion: null }], status: null } })] });
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "waiting_ci");
  assert.equal(store.getLog().length, 0);
});

test("an already-rejected PR is not evaluated twice", async () => {
  const { store, engine } = setup({ prs: [makePr({ diffHash: "diff-1", reviews: [] })] });
  await engine.evaluatePull("acme/site", 7);
  await engine.evaluatePull("acme/site", 7);
  assert.equal(store.getLog().length, 1);
});

test("a duplicate diff of an already-paid PR is rejected", async () => {
  const pr1 = makePr();
  const pr2 = makePr({ pull: { ...makePr().pull, number: 8, title: "Same change again" }, diffHash: "diff-1" });
  const { store, fiber, engine } = setup({ prs: [pr1, pr2] });
  addContributor(store, fiber);
  assert.equal((await engine.evaluatePull("acme/site", 7)).status, "paid");
  const r = await engine.evaluatePull("acme/site", 8);
  assert.equal(r.status, "rejected");
  const failed = r.verdict.checks.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.rule), ["not_duplicate_diff"]);
});

test("the daily cap stops the second payout of the day", async () => {
  const pr1 = makePr();
  const pr2 = makePr({ pull: { ...makePr().pull, number: 8 }, diffHash: "diff-2" });
  const { store, fiber, engine } = setup({ config: { dailyCapPerContributor: 3, totalCapPerChannel: 400 }, prs: [pr1, pr2] });
  addContributor(store, fiber);
  assert.equal((await engine.evaluatePull("acme/site", 7)).status, "paid");
  const r = await engine.evaluatePull("acme/site", 8);
  assert.equal(r.status, "rejected");
  assert.equal(r.verdict.checks.find((c) => c.rule === "daily_cap").ok, false);
});

test("a payout waits for the contributor, then is paid once their node has a ready channel and invoices", async () => {
  const { store, fiber, engine } = setup();
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "awaiting_contributor");
  assert.equal(fiber.sent.length, 0);
  // The contributor shows up later with a ready channel and an invoice pool.
  addContributor(store, fiber);
  await engine.processDue();
  const p = store.listPayouts()[0];
  assert.equal(p.status, "paid");
  assert.equal(fiber.sent.length, 1);
  const types = store.getLog().map((e) => e.type);
  assert.deepEqual(types, ["evaluation", "payout_scheduled", "payout_waiting", "payout"]);
});

test("the service node opens a channel when the contributor has none and has testnet CKB", async () => {
  const { store, fiber, engine } = setup();
  store.setContributor("carol", "02" + "cd".repeat(32), "ckt1test", { code_hash: "0x00", hash_type: "type", args: "0x01" });
  store.addInvoice({ pubkey: "02" + "cd".repeat(32), login: "carol", ...fakeInvoice(200000000, 1) });
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "awaiting_contributor");
  assert.equal(fiber.channels.length, 1);
  assert.equal(fiber.channels[0].state.state_name, "NegotiatingFunding");
  assert.ok(store.getLog().some((e) => e.type === "channel_opening"));
});

test("a veto window holds the payout and the admin can veto it", async () => {
  const { store, fiber, engine } = setup({ config: { vetoWindowMinutes: 5 } });
  addContributor(store, fiber);
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "approved");
  assert.equal(r.payout.status, "queued_veto");
  assert.equal(fiber.sent.length, 0);
  const v = await engine.vetoPayout(r.payout.id, "admin");
  assert.equal(v.ok, true);
  assert.equal(v.payout.status, "vetoed");
  await engine.processDue();
  assert.equal(store.listPayouts()[0].status, "vetoed");
  assert.equal(fiber.sent.length, 0);
  assert.ok(store.getLog().some((e) => e.type === "payout_vetoed"));
});

test("a failed payout is logged and can be retried by the admin", async () => {
  const { store, fiber, engine } = setup();
  addContributor(store, fiber);
  fiber.failNext = true;
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "failed");
  assert.ok(store.getLog().some((e) => e.type === "payout_failed"));
  const retry = await engine.retryPayout(r.payout.id);
  assert.equal(retry.ok, true);
  assert.equal(retry.payout.status, "paid");
  assert.equal(store.getPr("acme/site", 7).status, "paid");
});

test("sweep evaluates merged PRs that have not been seen yet", async () => {
  const { store, fiber, engine } = setup();
  addContributor(store, fiber);
  await engine.sweep();
  assert.equal(store.listPayouts().length, 1);
  assert.equal(store.listPayouts()[0].status, "paid");
});

test("a payout with no route to the browser node waits, then is paid once the browser reconnects", async () => {
  const { store, fiber, engine } = setup();
  addContributor(store, fiber);
  fiber.noRoute = true;
  const r = await engine.evaluatePull("acme/site", 7);
  assert.equal(r.status, "awaiting_contributor");
  assert.equal(store.listPayouts()[0].status, "awaiting_contributor");
  await engine.processDue(); // still offline: still waiting, not failed, not logged twice
  assert.equal(store.listPayouts()[0].status, "awaiting_contributor");
  fiber.noRoute = false; // the browser reconnects
  await engine.processDue();
  assert.equal(store.listPayouts()[0].status, "paid");
  const types = store.getLog().map((e) => e.type);
  assert.equal(types.filter((t) => t === "payout_waiting").length, 1);
  assert.equal(types.filter((t) => t === "payout_failed").length, 0);
  assert.equal(types[types.length - 1], "payout");
});
