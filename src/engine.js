// The engine: pulls facts from GitHub, runs the rules, writes the hash-chained log,
// and pays approved PRs through the service node's Fiber channel.
import { evaluate, ckbToShannons, shannonsToCkb } from "./rules.js";
import { closingIssueNumbers } from "./github.js";
import { describeChannel, fromHex, CHANNEL_READY } from "./fiber.js";

const PAYMENT_TIMEOUT_MS = 45000;
const PENDING_CHANNEL_STATES = new Set(["NegotiatingFunding", "CollaboratingFundingTx", "SigningCommitment", "AwaitingChannelReady"]);
// The accepting browser node must contribute Fiber's minimum (99 CKB occupied + 1 CKB shutdown fee)
// plus a little for the funding transaction fee.
export const MIN_ACCEPT_FUNDING = 100_500_000_00; // 100.5 CKB in shannons

export function startOfUtcDay(now = new Date()) {
  return now.toISOString().slice(0, 10) + "T00:00:00.000Z";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Engine {
  constructor({ store, github, fiber, getConfig, balanceOf = null, log = () => {} }) {
    this.store = store;
    this.github = github;
    this.fiber = fiber;
    this.getConfig = getConfig;
    this.balanceOf = balanceOf; // async (pubkey) => CKB shannons held by the browser node's own address
    this.log = log;
    this.busy = false;
    this.lastSweep = null;
    this.lastSweepError = null;
    this.lastOpenAttempt = new Map();
  }

  // ---- GitHub facts ----
  async collectPriceCandidates(pr) {
    const candidates = [];
    const latestEvent = (events, label) => events.filter((e) => e.label === label).at(-1);
    const prEvents = await this.github.getLabelEvents(pr.repo, pr.number, `PR #${pr.number}`);
    for (const label of pr.labels) {
      const e = latestEvent(prEvents, label);
      if (e) candidates.push(e);
    }
    for (const n of closingIssueNumbers(pr.body)) {
      try {
        const issue = await this.github.getIssue(pr.repo, n);
        const events = await this.github.getLabelEvents(pr.repo, n, `issue #${n}`);
        for (const label of issue.labels) {
          const e = latestEvent(events, label);
          if (e) candidates.push(e);
        }
      } catch (err) {
        this.log(`could not read issue #${n}: ${err.message}`);
      }
    }
    return candidates;
  }

  // ---- evaluation ----
  // Returns { status, verdict? } where status is one of:
  //   not_merged | waiting_ci | already_final | rejected | approved | paid | awaiting_contributor | payout_failed | vetoed
  async evaluatePull(repo, number) {
    const existing = this.store.getPr(repo, number);
    if (existing && ["rejected", "paid", "awaiting_contributor", "payout_failed", "vetoed"].includes(existing.status)) {
      return { status: existing.status, pr: existing };
    }
    const config = this.getConfig();
    const pr = await this.github.getPull(repo, number);
    if (!pr.merged) return { status: "not_merged" };

    const [reviews, ci, priceCandidates, diffHash] = await Promise.all([
      this.github.getReviews(repo, number),
      this.github.getCi(repo, pr.mergeCommitSha),
      this.collectPriceCandidates(pr),
      this.github.getDiffHash(repo, number),
    ]);

    const verdict = evaluate(
      {
        pr: { repo, number, author: pr.author, merged: pr.merged, baseRef: pr.baseRef, createdAt: pr.createdAt },
        ci,
        reviews,
        diffHash,
        changedLines: pr.changedLines,
        priceCandidates,
        paidDiffHashes: this.store.paidDiffHashes(),
        paidTodayShannons: this.store.paidToLoginSince(pr.author, startOfUtcDay()),
        totalPaidShannons: this.store.totalCommitted(),
      },
      config,
    );

    if (verdict.pendingCi) return { status: "waiting_ci" };

    // Every evaluation, pass or fail, goes into the log with the reason for each rule.
    const entry = this.store.appendLog("evaluation", {
      repo,
      pr: number,
      title: pr.title,
      url: pr.url,
      author: pr.author,
      passed: verdict.passed,
      size_label: verdict.label,
      amount_ckb: verdict.amount ? shannonsToCkb(verdict.amount) : null,
      checks: verdict.checks.map((c) => ({ rule: c.rule, ok: c.ok, detail: c.detail })),
    });

    const base = {
      repo,
      number,
      author: pr.author,
      title: pr.title,
      url: pr.url,
      merged_at: pr.mergedAt,
      merge_commit_sha: pr.mergeCommitSha,
      diff_hash: diffHash,
      changed_lines: pr.changedLines,
      size_label: verdict.label,
      amount: verdict.amount,
    };

    if (!verdict.passed) {
      const failed = verdict.checks.filter((c) => !c.ok).map((c) => `${c.rule}: ${c.detail}`);
      this.store.savePr({ ...base, status: "rejected", note: failed.join("; ") });
      return { status: "rejected", verdict, entry };
    }

    const now = Date.now();
    const vetoMs = config.vetoWindowMinutes * 60_000;
    const vetoUntil = vetoMs > 0 ? new Date(Math.max(now, Date.parse(pr.mergedAt) + vetoMs)).toISOString() : null;
    const payout = this.store.createPayout({
      repo,
      pr_number: number,
      login: pr.author,
      amount: verdict.amount,
      status: vetoUntil ? "queued_veto" : "due",
      veto_until: vetoUntil,
    });
    this.store.savePr({ ...base, status: "approved", note: vetoUntil ? `payout #${payout.id} waits for the veto window until ${vetoUntil}` : `payout #${payout.id}` });
    this.store.appendLog("payout_scheduled", {
      payout_id: payout.id,
      repo,
      pr: number,
      to: pr.author,
      amount_ckb: shannonsToCkb(verdict.amount),
      size_label: verdict.label,
      veto_window_minutes: config.vetoWindowMinutes,
      veto_until: vetoUntil,
    });

    if (vetoUntil) return { status: "approved", verdict, payout, entry };

    const after = await this.attemptPayout(payout.id);
    return { status: after.status, verdict, payout: after, entry };
  }

  // ---- channels ----
  async channelsFor(pubkey) {
    const all = await this.fiber.listChannels(false);
    return all.filter((c) => c.pubkey === pubkey).map(describeChannel);
  }

  // Opens a channel from the service node to a contributor's browser node if none exists.
  // The browser node accepts with 100 CKB of its own (Fiber's minimum for the accepting side),
  // so we only open once its address holds enough testnet CKB.
  async ensureChannel(pubkey) {
    const config = this.getConfig();
    const channels = await this.channelsFor(pubkey);
    if (channels.some((c) => c.state === CHANNEL_READY || PENDING_CHANNEL_STATES.has(c.state))) return channels;
    const last = this.lastOpenAttempt.get(pubkey) || 0;
    if (Date.now() - last < 60_000) return channels;
    if (this.balanceOf) {
      const balance = await this.balanceOf(pubkey);
      if (balance < MIN_ACCEPT_FUNDING) {
        throw new Error("the contributor's browser node needs testnet CKB first (about 101 CKB) to accept the channel");
      }
    }
    this.lastOpenAttempt.set(pubkey, Date.now());
    const amountShannons = ckbToShannons(config.channelFundingCkb);
    await this.fiber.openChannel({ pubkey, amountShannons });
    this.store.appendLog("channel_opening", { pubkey, amount_ckb: config.channelFundingCkb });
    return this.channelsFor(pubkey);
  }

  // ---- payouts ----
  async attemptPayout(payoutId) {
    const p = this.store.getPayout(payoutId);
    if (!p || !["due", "awaiting_contributor"].includes(p.status)) return p;

    const waiting = (error) => {
      const before = p.status;
      const updated = this.store.updatePayout(p.id, { status: "awaiting_contributor", error });
      this.setPrStatus(p.repo, p.pr_number, "awaiting_contributor", error);
      if (before !== "awaiting_contributor") {
        this.store.appendLog("payout_waiting", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), reason: error });
      }
      return updated;
    };

    const contributor = this.store.getContributor(p.login);
    if (!contributor) return waiting("contributor has not opened the contributor page yet");

    let channels;
    try {
      channels = await this.ensureChannel(contributor.pubkey);
    } catch (err) {
      return waiting(`could not open a channel to the contributor's browser node: ${err.message}`);
    }
    const ready = channels.find((c) => c.state === CHANNEL_READY);
    if (!ready) {
      const st = channels[0]?.state || "opening";
      return waiting(`channel to the contributor's browser node is not ready yet (${st})`);
    }

    const invoice = this.store.takeUnusedInvoice(contributor.pubkey, p.amount);
    if (!invoice) return waiting(`no unused ${shannonsToCkb(p.amount)} CKB invoice left in the contributor's pool`);

    this.store.updatePayout(p.id, { status: "paying", invoice: invoice.invoice, payment_hash: invoice.payment_hash, pubkey: contributor.pubkey });
    const t0 = Date.now();
    try {
      const sent = await this.fiber.sendPayment({ invoice: invoice.invoice });
      const hash = sent.payment_hash || invoice.payment_hash;
      let status = sent.status;
      let fee = sent.fee;
      while (status !== "Success" && status !== "Failed" && Date.now() - t0 < PAYMENT_TIMEOUT_MS) {
        await sleep(400);
        const cur = await this.fiber.getPayment(hash);
        status = cur.status;
        fee = cur.fee;
        if (status === "Failed") {
          const err = cur.failed_error || "payment failed";
          this.store.updatePayout(p.id, { status: "failed", error: err, duration_ms: Date.now() - t0 });
          this.setPrStatus(p.repo, p.pr_number, "payout_failed", err);
          this.store.appendLog("payout_failed", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), payment_hash: hash, error: err });
          return this.store.getPayout(p.id);
        }
      }
      if (status !== "Success") {
        const err = `payment did not finish within ${PAYMENT_TIMEOUT_MS / 1000}s (last status: ${status})`;
        this.store.updatePayout(p.id, { status: "failed", error: err, duration_ms: Date.now() - t0 });
        this.setPrStatus(p.repo, p.pr_number, "payout_failed", err);
        this.store.appendLog("payout_failed", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), payment_hash: hash, error: err });
        return this.store.getPayout(p.id);
      }
      const durationMs = Date.now() - t0;
      this.store.markInvoiceUsed(invoice.payment_hash);
      this.store.updatePayout(p.id, { status: "paid", payment_hash: hash, fee: fee ? fromHex(fee) : 0, duration_ms: durationMs });
      this.setPrStatus(p.repo, p.pr_number, "paid", `payout #${p.id} paid`);
      this.store.appendLog("payout", {
        payout_id: p.id,
        repo: p.repo,
        pr: p.pr_number,
        to: p.login,
        amount_ckb: shannonsToCkb(p.amount),
        payment_hash: hash,
        fee_shannons: fee ? fromHex(fee) : 0,
        duration_ms: durationMs,
        invoice: invoice.invoice.slice(0, 24) + "…",
      });
      return this.store.getPayout(p.id);
    } catch (err) {
      const msg = err.message || String(err);
      // No route to the contributor's browser node usually means the browser is offline or has not reconnected yet.
      // The payout waits and is retried every few seconds instead of being marked failed for good.
      if (/failed to build route/i.test(msg)) {
        return waiting(`no route to the contributor's browser node yet (is the contributor page open and connected?): ${msg}`);
      }
      this.store.updatePayout(p.id, { status: "failed", error: msg, duration_ms: Date.now() - t0 });
      this.setPrStatus(p.repo, p.pr_number, "payout_failed", msg);
      this.store.appendLog("payout_failed", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), error: msg });
      return this.store.getPayout(p.id);
    }
  }

  // Admin veto during the veto window.
  async vetoPayout(payoutId, by = "admin") {
    const p = this.store.getPayout(payoutId);
    if (!p) return { ok: false, error: "payout not found" };
    if (p.status !== "queued_veto") return { ok: false, error: `payout is ${p.status}, not waiting in a veto window` };
    if (Date.parse(p.veto_until) <= Date.now()) return { ok: false, error: "the veto window has already closed" };
    this.store.updatePayout(p.id, { status: "vetoed", error: `vetoed by ${by}` });
    this.setPrStatus(p.repo, p.pr_number, "vetoed", `payout #${p.id} vetoed`);
    this.store.appendLog("payout_vetoed", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), by });
    return { ok: true, payout: this.store.getPayout(p.id) };
  }

  // Admin retry of a failed payout.
  async retryPayout(payoutId) {
    const p = this.store.getPayout(payoutId);
    if (!p) return { ok: false, error: "payout not found" };
    if (p.status !== "failed") return { ok: false, error: `payout is ${p.status}; only failed payouts can be retried` };
    this.store.updatePayout(p.id, { status: "due", error: null });
    this.store.appendLog("payout_retry", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login });
    const updated = await this.attemptPayout(p.id);
    return { ok: true, payout: updated };
  }

  setPrStatus(repo, number, status, note) {
    const pr = this.store.getPr(repo, number);
    if (pr) this.store.savePr({ ...pr, status, note });
  }

  // Moves queued payouts into "due" once their veto window closes, then tries all pending payouts.
  async processDue() {
    const now = Date.now();
    for (const p of this.store.pendingPayouts()) {
      await this.attemptPayout(p.id);
    }
    for (const p of this.store.listPayouts(200)) {
      if (p.status === "queued_veto" && Date.parse(p.veto_until) <= now) {
        this.store.updatePayout(p.id, { status: "due" });
        this.store.appendLog("payout_due", { payout_id: p.id, repo: p.repo, pr: p.pr_number, to: p.login, amount_ckb: shannonsToCkb(p.amount), note: "veto window closed" });
        await this.attemptPayout(p.id);
      }
    }
  }

  // Polling fallback: look for merged PRs that have not been evaluated yet.
  async sweep() {
    if (this.busy) return;
    this.busy = true;
    try {
      const config = this.getConfig();
      for (const repo of config.repos) {
        let pulls;
        try {
          pulls = await this.github.listRecentlyClosedPulls(repo, 10);
        } catch (err) {
          this.lastSweepError = err.message;
          this.log(`sweep ${repo}: ${err.message}`);
          continue;
        }
        for (const p of pulls.filter((x) => x.merged).reverse()) {
          if (this.store.getPr(repo, p.number)) continue;
          try {
            await this.evaluatePull(repo, p.number);
          } catch (err) {
            this.lastSweepError = err.message;
            this.log(`evaluate ${repo}#${p.number}: ${err.message}`);
          }
        }
      }
      this.lastSweep = new Date().toISOString();
      this.lastSweepError = null;
    } finally {
      this.busy = false;
    }
  }
}
