# Tally: Fiber use and system design

## Why Fiber

Tally pays many small amounts, one per merged pull request, and the contributor should be paid right away. An on-chain payment costs a fee and a confirmation wait every time. A Fiber channel is funded once and then carries many payments instantly with no per-payment blockchain fee. The channel balance also acts as the team's budget: a team can never pay out more than it funded.

Measured on testnet: a service node paid a browser-created invoice in **333 ms**, and the first live merge-to-payout run paid 2 CKB in **810 ms** with **0 fee** (decision log entry #31).

## System overview

![Tally system design](architecture.svg)

| Part | Role |
| --- | --- |
| GitHub | Source of truth for PRs, reviews, CI check runs, labels and the label timeline. Sends signed webhooks. |
| Tally server (Node) | Receives webhooks, sweeps for missed merges every 20 s, runs the rules engine, keeps the log and pays. Also serves the pages and JSON API. |
| Fiber service node (`fnn` v0.10.1) | The team's node. Opens channels and sends payments. Exposes RPC (:8247), P2P (:8248) and a WebSocket listener (:8249) for browser nodes. |
| Contributor browser node (`fiber-js` 0.10.1) | Runs in the contributor page. Accepts the channel, creates invoices and receives payments. |
| SQLite store | Team config, contributors, invoices, payouts and the log. |

## Main user flow

```mermaid
sequenceDiagram
  autonumber
  participant M as Maintainer
  participant C as Contributor browser node
  participant T as Tally server
  participant F as Fiber service node
  participant G as GitHub
  M->>G: Label issue XS, S, M or L (before work starts)
  C->>T: Register login, pubkey and invoice pool
  T->>F: open_channel (500 CKB) to the browser node
  F-->>C: Channel opens, browser node auto-accepts
  C->>G: Open PR that says Closes #N
  G->>G: Team reviewer approves, CI passes, PR merged
  G-->>T: Signed webhook (or 20 s sweep finds it)
  T->>G: Read reviews, check runs, labels, diff
  T->>T: Rules engine evaluates, entry appended to hash-chained log
  T->>F: send_payment with an invoice from the pool
  F->>C: Payment over the channel (no on-chain transaction)
  T->>F: get_payment until Success
  T->>T: Log payout with payment hash and duration
```

## The rules engine

A payment is created only if every rule passes. Each rule is a small pure function with unit tests.

1. Merged into the default branch of an allowlisted repo.
2. CI checks on the merge commit are green (waits if still running; no checks is a fail).
3. Approved by a team reviewer who is not the author.
4. Minimum changed lines, and the diff hash is not a duplicate of a paid PR.
5. Price comes from the price card by size label, set by a team member before the PR was opened.
6. Daily cap per contributor and total cap per channel are not exceeded.
7. Optional veto window, during which an admin can block the payout.

No AI decides. Every evaluation, pass or fail, is logged with the reason for each rule.

## Payout state machine

```mermaid
stateDiagram-v2
  [*] --> queued_veto: veto window above 0
  [*] --> due: veto window is 0
  queued_veto --> due: window ends
  queued_veto --> vetoed: admin veto
  due --> paying: send_payment
  due --> awaiting_contributor: browser node not reachable
  awaiting_contributor --> paying: node reconnects
  paying --> paid: get_payment is Success
  paying --> failed: payment error
  failed --> due: admin retry
  paid --> [*]
  vetoed --> [*]
```

Invoices stay valid for 7 days, so a payout can wait for a closed browser tab.

## Tamper-evident log

Each log entry stores `seq, ts, type, data, prev, hash`, where `hash = SHA-256(prev + "\n" + JSON.stringify({seq, ts, type, data}))`. The first entry uses 64 zeros as `prev`. The `/verify` page downloads the log and recomputes the whole chain in the browser with WebCrypto, so the server does not have to be trusted.

## Design decisions

- **Invoice pool in the browser.** The server can pay even when the contributor's tab is closed at merge time.
- **One channel per contributor.** Simple and safe, at the cost of one on-chain funding transaction per contributor.
- **Rules, not AI.** Decisions are reproducible and easy to audit.
- **Reviewer, label timing and CI checks.** These guard against self-approved, late-priced or unverified work.
- **Always-on server.** The Fiber node needs a long-running machine, so Tally is not fully serverless.

## Known limits

- Testnet and CKB only. Stablecoins are not tested.
- The contributor's GitHub login is self-declared today. GitHub sign-in is the planned fix.
- Each contributor needs their own channel, which takes about 2 minutes to open.
- One team per instance.

## Verify it yourself

- Public decision log: https://tally-iota-ebon.vercel.app/verify
- Activity feed with the real payout: https://tally-iota-ebon.vercel.app/activity
- The merged PR: https://github.com/Precido2/TALLY/pull/8
- Run the tests: `npm install && npm test`
