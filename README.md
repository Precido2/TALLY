# Tally — a running tab for dev teams on Fiber

Tally is a user-facing web product for the "Show Me the Use Case" Fiber Network hackathon (Nervos Community Catalyst, Quest 3).

A dev team (agency, startup, or open-source project) funds a Fiber payment channel for its contributors. Each unit of work is a merged GitHub pull request. When fixed rules pass, the contributor is paid instantly through the channel, in the amount set by a public price card. **Rules decide, not AI.** Every decision goes into a tamper-evident log. The team sets the cap and the contributor can walk away at any time.

## Who it is for

- Small development agencies and startups that pay freelancers.
- Open-source projects that pay contributors.

**Pain:** freelancers wait weeks for invoices; buyers fear paying for work that isn't accepted. Tally closes both gaps with rules both sides can read.

**Revenue (planned, no numbers invented):** a small percentage of volume, or a flat monthly fee per team.

**Onboarding:** a team installs the GitHub webhook, funds a channel, and shares one contributor link.

## How it differs from bounty platforms

Bounty platforms (Algora, IssueHunt) pay a lump sum per bounty. Tally is a **running tab**: one channel funded once, then many small payments, one per verified unit, with a hard cap, no per-payment blockchain fee, and the contributor paid within about a second of the merge. We do not claim Tally is cheaper or faster than Bitcoin's Lightning Network; we have no evidence for that.

## How it uses Fiber

```
 contributor's browser                         team's server                          GitHub
 ┌───────────────────────────┐                ┌──────────────────────────┐          ┌──────────┐
 │ Fiber node (fiber-js    │◄── WebSocket ──►│ fnn v0.10.1 service node │◄── webhook / REST ──┤ PRs, CI, │
 │ 0.10.1, in the page)     │   :8249         │  RPC :8247  P2P :8248    │          │ reviews  │
 │                          │                │                          │          └──────────┘
 │ creates invoice pool ────┼── POST ───────►│ rules engine → log       │
 │                          │◄── TLC payment ─┤ payout: send_payment     │
 └──────────────────────────┘   (direct channel)└──────────────────────────┘
```

1. The contributor opens `/contributor`. The page starts a Fiber node in the browser with `@nervosnetwork/fiber-js@0.10.1` (cross-origin isolated page, testnet keys kept in `localStorage`). It connects to the service node's WebSocket listener and pre-creates a pool of invoices (three per price-card amount), registering them with the server.
2. The service node opens a **500 CKB channel to the contributor's browser node** (`open_channel`, `funding_amount = 0xba43b7400`). The browser node auto-accepts with Fiber's minimum contribution for the accepting side (100 CKB). The channel reaches `ChannelReady` in about 1.5–2 minutes on testnet.
3. When a PR is merged, the server evaluates the rules (below). If they pass, it pays one invoice from the pool with `send_payment` and polls `get_payment` until `Success`.
4. The contributor's page shows the channel balance and the payout history. The team page shows live counters read from the node RPC: channels open, spendable channel balance, on-chain transactions used, payments sent, peers.

Why the pool: contributors' browsers may be closed at merge time. The invoices already exist and are registered, so the server can pay as soon as the contributor's node is reachable. If it is not reachable, the payout waits in `awaiting_contributor` and is sent on the next attempt after the page reconnects.

### Why the browser node needs 100 CKB of testnet CKB

Fiber's accepting side must contribute at least 99 CKB (occupied capacity of the commitment lock) + 1 CKB (shutdown fee) of its own. A one-way channel with a zero contribution from the acceptor is rejected by the node. So the contributor page shows the browser node's CKB address and a single button that asks the public Nervos testnet faucet (`POST https://faucet-api.nervos.org/claim_events`, 10,000 CKB test tokens) for that address. That 100 CKB is locked in the channel as the contributor's bond and comes back when the channel closes. It is testnet CKB only.

### Measured numbers (this build, testnet, on a local machine)

- Service node (native `fnn`) → browser node payment: **333 ms** end to end (`send_payment` → `get_payment` = `Success`), fee 0, 1 CKB moved (service balance 400 → 399, contributor side 0 → 1).
- Browser node start in the page: about 3.5–5 s.
- Channel open (`open_channel` → `ChannelReady`): about 90–110 s.
- Payout duration shown on the team page is the real measured time of each `send_payment` call.

## The rules engine

A payment is created only if **all** of these pass. Each rule is a small pure function in `src/rules.js` with unit tests in `src/rules.test.js`.

1. **`merged_into_allowlisted_repo`** — the PR was merged into the default branch of an allowlisted repo.
2. **`ci_green_on_merge_commit`** — every check run on the merge commit is completed with `success`, `neutral` or `skipped` (and no failing legacy commit status). If checks are still running, the evaluation waits instead of rejecting. No checks at all is a fail.
3. **`approved_by_team_reviewer`** — at least one approving review from a different person than the author, and that reviewer is on the team's reviewer list. This is the human guard against AI-written or self-approved PRs. A later "changes requested" or a dismissed review cancels an approval; a plain comment does not.
4. **`min_changed_lines`** and **`not_duplicate_diff`** — the PR changes at least N lines (default 10) and its diff hash (SHA-256 of the unified diff) is not the same as a PR already paid.
5. **`price_from_card_before_work`** — the price comes from the price card by size label (XS/S/M/L). The label must have been set by a team member **before the work started**, where work starts when the PR was opened. Tally reads labels on the PR and on the issues the PR closes ("Closes #N"), and the time and actor of each "labeled" event from the GitHub timeline. Labels added after the PR was opened, by someone outside the team, or after merge are ignored. Two different valid size labels is a conflict and fails.
6. **`daily_cap`** and **`total_cap`** — the daily cap per contributor (UTC day) and the total cap for the channel are not exceeded. Amounts already paid or in flight count.
7. **Veto window** — optional, default 0 minutes. With 0 the payout is sent as soon as the merge is seen. With N minutes the payout sits in `queued_veto` until N minutes after the merge, and the admin can veto it. **Trade-off: a longer window means less instant payment.**

Every evaluation — pass or fail — is appended to the hash-chained log with the detail string of each rule.

## The hash-chained log and `/verify`

`src/chain.js`: each entry stores `seq, ts, type, data, prev, hash` where `hash = SHA-256(prev + "\n" + JSON.stringify({seq, ts, type, data}))` and `prev` is 64 zeros for the first entry. Logged events: `genesis`, `evaluation`, `payout_scheduled`, `payout_waiting`, `payout_due`, `payout`, `payout_failed`, `payout_vetoed`, `payout_retry`, `channel_opening`, `config_change`.

`/verify` fetches `/api/log` and recomputes the whole chain **in the browser** with WebCrypto, showing `Chain OK` with the head hash, or the first broken entry. The "Simulate tampering" button edits a copy of one entry in the browser's memory only (the server's log is untouched) to show the verifier catching it.

## Pages

The site is a single-page shell (`public/js/shell.js`): the header, footer and theme are built once and switching pages swaps only the content, so nothing reloads and the contributor's in-browser Fiber node keeps running. Light and dark themes follow the system setting and can be toggled in the header.

- `/how-it-works` — a full visual walkthrough: system diagram, the eleven-step journey, an interactive Fiber channel, the seven rules, the payout life cycle, the hash chain, who controls what, safety nets and a glossary.
- `/hosting` — managed hosting for teams that cannot self-host (planned for mainnet; not live yet).

- `/` — overview: what Tally is, the three steps, the rules, who it is for.
- `/team` — price card, reviewers, caps, minimum lines, veto window, channel funding; live node counters and channel list read from RPC; payouts with Veto / Retry; evaluated PRs with the reason; contributors. Editing needs the admin token.
- `/contributor` — starts the in-browser Fiber node, shows the CKB address and faucet button, channel state, invoice pool, balance, received-over-Fiber, payout history.
- `/verify` — the public decision log, verified in the browser.

## Run steps (tested from a fresh checkout on macOS x86_64, Node 24.21)

### 1. The app

```bash
npm install
npm test          # 51 tests: rules, hash chain, engine integration
npm start         # http://localhost:8787  (without fnn the pages load, channel data shows an error)
```

Environment variables are listed in `.env.example`. For a quick local run:

```bash
ADMIN_TOKEN=local-dev-admin FIBER_RPC_URL=http://127.0.0.1:8247 npm start
```

### 2. The Fiber service node (`fnn` v0.10.1)

Download `fnn_v0.10.1-x86_64-darwin-portable.tar.gz` (or the Linux/Windows build) from the `nervosnetwork/fiber` v0.10.1 release. Do **not** use v0.11.0-rc1: it is incompatible with the browser package.

Create the node's CKB key **before first start** (fnn encrypts `ckb/key` in place when `FIBER_SECRET_KEY_PASSWORD` is set):

```bash
node -e '
import("@ckb-ccc/core").then(async ({ SignerCkbPrivateKey, ClientPublicTestnet }) => {
  const priv = "0x" + (await import("node:crypto")).randomBytes(32).toString("hex");
  const s = new SignerCkbPrivateKey(new ClientPublicTestnet(), priv);
  console.log("address:", await s.getRecommendedAddress());
  console.log("key:", priv.slice(2)); // save without the 0x prefix
});'
```

- Save the key (64 hex chars, **no `0x` prefix**) to `<data>/ckb/key`.
- Claim testnet CKB for the address: `POST https://faucet-api.nervos.org/claim_events` with `{"claim_event":{"address_hash":"ckt1...","amount":"10000"}}`. 500 CKB per channel comes out of this balance; 10,000 CKB funds many channels.
- `<data>/config.yml` is the bundled `config/testnet/config.yml` with these changes:

```yaml
fiber:
  listening_addr: "/ip4/127.0.0.1/tcp/8248"
  listening_addrs:
    - "/ip4/127.0.0.1/tcp/8249/ws"   # WebSocket listener for browser nodes
  announce_listening_addr: false
  announced_node_name: "tally-service"
rpc:
  listening_addr: "127.0.0.1:8247"
```

- Start it:

```bash
FIBER_SECRET_KEY_PASSWORD='choose-a-password' ./fnn -d <data> -c <data>/config.yml
curl -s localhost:8247 -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"node_info","params":[]}'
```

The server derives the peer id (`base58(0x12 0x20 + sha256(pubkey))`) and gives browsers `/ip4/127.0.0.1/tcp/8249/ws/p2p/<peer id>`. For a public demo put a TLS tunnel (Cloudflare tunnel, small VPS) in front of port 8249 and set `FIBER_WS_ADDR=/dns4/<host>/tcp/443/wss/p2p/<peer id>`.

### 3. GitHub

- Set `GITHUB_TOKEN` (read access to the allowlisted repo) and `GITHUB_WEBHOOK_SECRET`.
- Add a webhook on the repo: Payload URL `https://<host>/webhooks/github`, content type `application/json`, secret = `GITHUB_WEBHOOK_SECRET`, events: **Pull requests**, **Pull request reviews**, **Check suites**, **Pushes**. Deliveries are verified with `X-Hub-Signature-256` (HMAC-SHA256, constant-time compare).
- Even without the webhook, with `GITHUB_TOKEN` set Tally polls the allowlisted repos every 20 s for merged PRs it has not evaluated yet (`SWEEP_INTERVAL_MS`). Without a token, an admin can press "Check GitHub now" (unauthenticated reads, 60 requests/hour).
- **Labels.** Create the four size labels `XS`, `S`, `M`, `L` in the repo (Issues → Labels → New label). The price card uses those exact names.
- **CI on the merge commit.** The repo does not ship a workflow file (it was pushed with a token that lacks the `workflow` scope). Add `.github/workflows/ci.yml` in the GitHub web UI (Actions → New workflow → set up a workflow yourself) with this content, so every PR and every merge commit on `main` gets a check run:

```yaml
name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npm test
```


### 4. The flow

1. Maintainer creates an issue in the allowlisted repo and labels it `S` (or `XS`, `M`, `L`) **before** work starts.
2. Contributor opens `/contributor`, enters their GitHub login, starts their node, clicks "Get 10,000 test CKB" if asked, and waits for the channel to become ready (about 2 minutes). Keep the page open.
3. Contributor opens a PR that says `Closes #N`.
4. A **different** team member reviews and approves it; CI runs on the PR and, after merge, on the merge commit (`push` to `main`; see the workflow in GitHub setup above).
5. The PR is merged. Within seconds the evaluation appears in the log and, if it passed, the payout is sent over Fiber and appears on the contributor page and team page.

## Configuration

The team config lives in SQLite and is edited on `/team` (admin token required). Each change is written to the log as `config_change`. Defaults (also in `config.example.json`):

```json
{
  "teamName": "Tally demo team",
  "repos": ["Precido2/TALLY"],
  "defaultBranch": "main",
  "reviewers": ["Precido2"],
  "priceCard": { "XS": 1, "S": 2, "M": 5, "L": 10 },
  "minChangedLines": 10,
  "dailyCapPerContributor": 50,
  "totalCapPerChannel": 400,
  "vetoWindowMinutes": 0,
  "channelFundingCkb": 500
}
```

- `priceCard` values are CKB per merged PR (sent as shannons: 1 CKB = 10^8 shannons).
- `totalCapPerChannel` should stay at or below the spendable channel balance (the node keeps a 100 CKB reserve out of the 500 CKB funding, leaving 400 CKB spendable).
- `reviewers` is both the reviewer list (rule 3) and the list of people allowed to set size labels before work starts (rule 5).
- `TEAM_REPOS` and `TEAM_REVIEWERS` environment variables seed the config on first start only.

## Known limitations

- **One team per instance.** No sign-up, no multi-tenancy.
- **The contributor login is self-declared.** The contributor page asks for a GitHub username and binds it to the browser node that registered the invoices. Nothing proves the person controls that GitHub account, so someone could register another login before them and receive their payouts. Binding the login to GitHub (OAuth device flow or a gist challenge) is the obvious next step.
- **Payouts need the contributor's browser node reachable.** If the page is closed, the payout waits in `awaiting_contributor` and is sent when the node reconnects (invoices stay valid for 7 days).
- **A browser reload keeps the node identity, channel and invoices** (localStorage keys + IndexedDB). Clearing site data loses the Fiber/CKB keys; the channel would have to be closed/abandoned by the service node and reopened.
- **One channel per contributor.** Each contributor's browser node needs its own channel, which costs one on-chain funding transaction and about two minutes to open. A routing-node design (the browser node connecting through a public Fiber node) would remove the per-contributor channel but needs liquidity on the contributor's side.
- **Testnet only, CKB only.** Stablecoins (RUSD) are whitelisted in the node config but were **not tested**. Keysend was **not used**.
- **The webhook needs a public HTTPS endpoint.** Without one the 20 s polling fallback does the same job.
- **Review freshness is not checked.** Rule 3 follows the spec: any approving review from a team reviewer other than the author. It does not require the approval to be on the latest commit.
- **Diff hash** is the SHA-256 of the GitHub unified diff; a duplicate that changes context lines slightly would not match.
- **Veto window** logic is covered by unit/integration tests; it was not run against a live merge.
- **The contributor page cannot be served from a static host**: it needs the COOP/COEP headers (the server sends them on every response).
- **No video and no public hosting were produced in this build.** The app runs locally against testnet; hosting needs the tunnel described above and a machine that keeps `fnn` running (not serverless).

## What is mocked

- **Nothing in the app.** GitHub data comes from the live GitHub REST API and webhooks; balances, channels and payments come from the live `fnn` node RPC.
- **Tests only:** `src/engine.test.js` uses an in-memory SQLite store and fake GitHub and Fiber clients to exercise the real rules, log and payout state machine deterministically. Those fakes are never used by the server.
- **`/verify` "Simulate tampering"** edits a copy of the log in the browser's memory to demonstrate detection; the server's log is untouched.

## Repository layout

```
src/
  server.js      HTTP server, JSON API, webhook receiver, timers
  engine.js      evaluate a merged PR, write the log, pay over Fiber
  rules.js       the eight rule functions + evaluate()
  chain.js       hash chain (hashEntry, verifyChain)
  config.js      team config defaults and validation
  store.js       SQLite (node:sqlite)
  github.js      webhook signature check + read-only REST client
  fiber.js       JSON-RPC client for fnn, channel helpers
  address.js     CKB bech32m address from a lock script
  peerid.js      libp2p peer id from a Fiber pubkey
  *.test.js      51 tests (node --test)
public/
  index.html, team.html, contributor.html, verify.html
  css/app.css, js/common.js, js/team.js, js/contributor.js, js/verify.js
```

## Status of the end-to-end demo on GitHub

What has been run against live testnet and live GitHub:

- Service node `fnn` v0.10.1 on testnet, funded from the faucet, two peers.
- Browser node (`fiber-js` 0.10.1 in a cross-origin isolated page) connected to the service node over WebSocket, auto-accepting a 500 CKB channel funded by the service node, reaching `ChannelReady` in about 100 s.
- **Service node pays a browser-created invoice**: `send_payment` → `get_payment` = `Success` in 333 ms, fee 0, balances moved 400 → 399 CKB (service) and 0 → 1 CKB (browser side). This is the direction Tally needs, and it was the untested direction in the brief.
- Contributor page: node start, registration, invoice pool (12 invoices: 3 per price tier), faucet claim, channel state, balance, payout table.
- Team page: counters read from the node RPC; rules saved with the admin token and logged as `config_change`.
- `/verify`: chain verified in the browser with WebCrypto; tamper simulation caught at the first changed entry.
- Webhook endpoint: valid signature accepted, bad and missing signatures rejected (401).
- Real GitHub reads against `Precido2/TALLY` (public repo, unauthenticated): pull request, reviews, check runs, diff hash, label timeline, closing issues.

What has **not** been run live, and why:

- **A full real-GitHub payout.** It needs (a) a check run on the merge commit, which needs the workflow file above (the push token has no `workflow` scope), (b) a size label on an issue before the PR opens (the push token has no issues/labels write permission, and no PR could be opened with it either), and (c) an approving review from a **second** GitHub account on the reviewer list (GitHub does not let an author approve their own PR). The branch `demo/changelog-helper` is already pushed with a 15-line helper script, ready for a PR.
- The full payout state machine (evaluation → log → queued/awaiting → paid/failed → retry, veto window, caps, duplicate diff) is covered by 11 engine integration tests against an in-memory store and fake GitHub/Fiber clients.

