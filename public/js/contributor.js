// Contributor page: runs a Fiber node in the browser, accepts the team's channel,
// pre-creates a pool of invoices, and shows balance and payout history.
import { Fiber, randomSecretKey } from "/vendor/fiber-js.js";
import { parseDocument } from "/vendor/yaml/index.js";
import { api, esc, ckb, fmtTime, timeAgo, shortHash, highlightNav } from "/js/common.js";

highlightNav();

const POOL_PER_AMOUNT = 3;
const INVOICE_EXPIRY_SECONDS = 7 * 86400;
const PENDING_STATES = ["NegotiatingFunding", "CollaboratingFundingTx", "SigningCommitments", "AwaitingTxSignatures", "AwaitingChannelReady"];

// This page stays alive while you browse other pages (the app shell detaches its content instead of destroying it),
// so every lookup is scoped to this page's own container and never touches another page's elements.
const root = (window.__tallyRoutes && window.__tallyRoutes["/contributor"]) || document.querySelector('[data-route="/contributor"]');
const $ = (id) => root.querySelector("#" + id);
const state = {
  fiber: null,
  started: false,
  starting: false,
  login: "",
  pubkey: null,
  pubkey: "",
  lockScript: null,
  wsAddr: "",
  priceCard: null,
  server: null, // last /api/contributors/:login response
  peers: 0,
  error: null,
  faucetBusy: false,
  channelBusy: false,
  lastChannelTry: 0,
  lastPoolFill: 0,
  lastReconnect: 0,
  lastPayoutCount: 0,
};

const toHex = (u8) => "0x" + [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => new Uint8Array(h.replace(/^0x/, "").match(/../g).map((x) => parseInt(x, 16)));
const randomHex32 = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

$("coi").textContent = crossOriginIsolated ? "yes" : "no";
if (!crossOriginIsolated) {
  $("alerts").innerHTML = `<div class="note bad"><strong>This page is not cross-origin isolated.</strong> The browser Fiber node cannot start without the <code>Cross-Origin-Opener-Policy</code> and <code>Cross-Origin-Embedder-Policy</code> headers. Make sure you opened it from the Tally server, not as a local file.</div>`;
}

// ---------- invoice pool (kept in localStorage so reloads reuse the same invoices) ----------
function loadPool() {
  try {
    return JSON.parse(localStorage.getItem("tally.pool") || "[]");
  } catch {
    return [];
  }
}
function savePool(pool) {
  localStorage.setItem("tally.pool", JSON.stringify(pool));
}

async function ensurePool() {
  const login = state.login;
  const pool = loadPool().filter((e) => e.login === login && Date.now() - e.createdAt < (INVOICE_EXPIRY_SECONDS - 3600) * 1000);
  const amounts = new Map();
  for (const [size, price] of Object.entries(state.priceCard || {})) {
    const shannons = Math.round(Number(price) * 1e8);
    if (shannons > 0 && !amounts.has(shannons)) amounts.set(shannons, size);
  }
  let created = 0;
  for (const [amount, size] of amounts) {
    let have = pool.filter((e) => e.amount === amount).length;
    while (have < POOL_PER_AMOUNT) {
      const r = await state.fiber.newInvoice({
        amount: "0x" + BigInt(amount).toString(16),
        currency: "Fibt",
        payment_preimage: randomHex32(),
        description: `Tally payout ${size}`,
        expiry: "0x" + INVOICE_EXPIRY_SECONDS.toString(16),
      });
      pool.push({ login, payment_hash: String(r.invoice.data.payment_hash).toLowerCase(), invoice: r.invoice_address, amount, size, createdAt: Date.now() });
      have++;
      created++;
      savePool(pool);
    }
  }
  savePool(pool);
  return { pool, created };
}

async function register(pool) {
  await api("/api/contributors/register", {
    method: "POST",
    body: {
      login: state.login,
      pubkey: state.pubkey,
      lockScript: state.lockScript,
      invoices: pool.map((e) => ({ payment_hash: e.payment_hash, invoice: e.invoice, amount: e.amount, size: e.size })),
    },
  });
}

// ---------- start ----------
async function startNode(login) {
  if (state.starting || state.started) return;
  state.starting = true;
  state.login = login;
  state.error = null;
  localStorage.setItem("tally.login", login);
  render();
  try {
    const cfg = await api("/api/config");
    state.wsAddr = cfg.wsAddr;
    state.priceCard = cfg.config.priceCard;
    if (!state.wsAddr) throw new Error("The Tally server could not find its Fiber service node. Is fnn running?");

    const fiber = new Fiber();
    state.fiber = fiber;
    let fiberKey = localStorage.getItem("tally.fiberKey");
    if (!fiberKey) {
      fiberKey = toHex(randomSecretKey());
      localStorage.setItem("tally.fiberKey", fiberKey);
    }
    let ckbKey = localStorage.getItem("tally.ckbKey");
    if (!ckbKey) {
      ckbKey = toHex(randomSecretKey());
      localStorage.setItem("tally.ckbKey", ckbKey);
    }

    const config = parseDocument(fiber.getDefaultConfig("testnet", "https://testnet.ckbapp.dev/"), { schema: "failsafe" });
    config.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
    config.setIn(["fiber", "bootnode_addrs"], []);
    config.setIn(["fiber", "announce_listening_addr"], "false");
    config.deleteIn(["fiber", "announced_addrs"]);
    await fiber.start(config.toString({ lineWidth: 0 }), fromHex(fiberKey), fromHex(ckbKey), undefined, "info", "/wasm");

    const info = await fiber.nodeInfo();
    state.pubkey = info.pubkey;
    state.lockScript = info.default_funding_lock_script;
    state.started = true;
    state.starting = false;
    render();

    await fiber.connectPeer({ address: state.wsAddr, save: false });
    state.peers = (await fiber.listPeers()).peers.length;

    const { pool } = await ensurePool();
    state.lastPoolFill = Date.now();
    await register(pool);
    await refresh();
    render();
  } catch (err) {
    state.starting = false;
    state.error = err && err.message ? err.message : String(err);
    render();
  }
}

// ---------- refresh ----------
let refreshing = false;
async function refresh() {
  if (refreshing || !state.started) return;
  refreshing = true;
  try {
    const data = await api(`/api/contributors/${encodeURIComponent(state.login)}`);
    state.server = data;
    if (state.error && state.error.startsWith("Could not reach")) state.error = null;
    try {
      state.peers = (await state.fiber.listPeers()).peers.length;
    } catch {}

    // The connection to the service node can drop (service restart, network change, sleeping laptop).
    // Without it the service node cannot route a payout to this browser, so dial it again.
    if (state.peers === 0 && state.wsAddr && Date.now() - state.lastReconnect > 10000) {
      state.lastReconnect = Date.now();
      try {
        await state.fiber.connectPeer({ address: state.wsAddr, save: false });
        state.peers = (await state.fiber.listPeers()).peers.length;
      } catch (err) {
        console.warn("reconnect to the service node failed", err);
      }
    }

    // Replenish the invoice pool when it runs low, or when new payouts appeared.
    const payoutCount = (data.payouts || []).length;
    const low = (data.pool || []).some((p) => p.unused < 1);
    if ((low || payoutCount !== state.lastPayoutCount) && Date.now() - state.lastPoolFill > 8000 && !state.filling) {
      state.lastPoolFill = Date.now();
      state.filling = true;
      state.lastPayoutCount = payoutCount;
      try {
        const { pool, created } = await ensurePool();
        if (created > 0) await register(pool);
        state.server = await api(`/api/contributors/${encodeURIComponent(state.login)}`);
      } catch (err) {
        console.warn("pool replenish failed", err);
      } finally {
        state.filling = false;
      }
    }

    // If the node is funded but no channel exists yet, ask the server to open one (it rate-limits itself).
    const s = state.server;
    if (s.registered && !s.needsFunding && !s.channel && !state.channelBusy && Date.now() - state.lastChannelTry > 15000) {
      state.lastChannelTry = Date.now();
      state.channelBusy = true;
      api(`/api/contributors/${encodeURIComponent(state.login)}/channel`, { method: "POST" })
        .catch(() => {})
        .finally(() => (state.channelBusy = false));
    }
    render();
  } catch (err) {
    state.error = err.message || String(err);
    render();
  } finally {
    refreshing = false;
  }
}

// ---------- actions ----------
async function claimFaucet() {
  if (state.faucetBusy) return;
  state.faucetBusy = true;
  render();
  try {
    await api(`/api/contributors/${encodeURIComponent(state.login)}/faucet`, { method: "POST" });
  } catch (err) {
    state.error = err.message;
  } finally {
    state.faucetBusy = false;
    setTimeout(refresh, 1500);
    render();
  }
}

async function openChannelNow() {
  state.channelBusy = true;
  state.error = null;
  render();
  try {
    const r = await api(`/api/contributors/${encodeURIComponent(state.login)}/channel`, { method: "POST" });
    if (!r.ok) state.error = r.error;
  } catch (err) {
    state.error = err.message;
  } finally {
    state.channelBusy = false;
    refresh();
  }
}

// ---------- render ----------
function badge(text, kind) {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

function channelKind(ch) {
  if (!ch) return "neutral";
  if (ch.state === "ChannelReady") return "ok";
  if (PENDING_STATES.includes(ch.state)) return "warn";
  return "bad";
}

function payoutBadge(status) {
  const map = { paid: ["paid", "ok"], paying: ["sending…", "warn"], due: ["due", "warn"], queued_veto: ["veto window", "warn"], awaiting_contributor: ["waiting for your node", "warn"], failed: ["failed", "bad"], vetoed: ["vetoed by admin", "bad"] };
  const [text, kind] = map[status] || [status, "neutral"];
  return badge(text, kind);
}

function render() {
  const s = state.server;
  // setup card
  $("setup-card").hidden = state.started || state.starting;
  $("start-btn").disabled = state.starting;
  $("start-btn").textContent = state.starting ? "Starting node…" : "Start my node";
  if (state.login && !$("login-input").value) $("login-input").value = state.login;

  $("node-card").hidden = !(state.started || state.starting);
  $("payouts-card").hidden = !state.started;
  if (!state.started) {
    $("node-badge").textContent = state.starting ? "starting…" : "not started";
    $("node-badge").className = "badge neutral";
  }

  // alerts
  const alerts = [];
  if (state.error) alerts.push(`<div class="note bad"><strong>Error.</strong> ${esc(state.error)}</div>`);
  if (state.starting) alerts.push(`<div class="note info">Starting your browser Fiber node. This takes a few seconds the first time.</div>`);
  if (state.started && s && s.registered) {
    if (s.needsFunding) {
      const claimed = s.faucet;
      if (claimed && !claimed.txHash) {
        alerts.push(`<div class="note info">Testnet CKB requested from the faucet for your node's address. Waiting for it to arrive on chain…</div>`);
      } else if (claimed && claimed.txHash) {
        alerts.push(`<div class="note info">Faucet transaction sent. Waiting for it to confirm on chain…</div>`);
      } else {
        alerts.push(`<div class="note warn"><strong>One step left: your browser node needs testnet CKB.</strong> Fiber asks the side that accepts a channel to put up 100 CKB of its own (99 CKB locked + 1 CKB shutdown fee). Click below to get 10,000 test CKB from the public Nervos faucet for this node's address — it is free and only on testnet.</div>`);
      }
    } else if (!s.channel) {
      alerts.push(`<div class="note info">Your node is funded. The team's service node is opening a ${ckb(state.server.channelFundingCkb || 500)} CKB channel to you. This takes about two minutes on testnet. Keep this page open.</div>`);
    } else if (PENDING_STATES.includes(s.channel.state)) {
      alerts.push(`<div class="note info">Channel is being opened (${esc(s.channel.state)}). This takes about two minutes on testnet. Keep this page open.</div>`);
    } else if (s.channel.state === "ChannelReady") {
      alerts.push(`<div class="note ok"><strong>Channel ready.</strong> Payouts for your merged PRs arrive here automatically.</div>`);
    } else {
      alerts.push(`<div class="note warn">Channel state: ${esc(s.channel.state)}. The team can reopen a channel from the team dashboard.</div>`);
    }
  }
  $("alerts").innerHTML = alerts.join("");

  if (state.started) {
    const ready = s && s.channel && s.channel.state === "ChannelReady";
    $("node-badge").textContent = ready ? "online · channel ready" : state.peers > 0 ? "online · no channel yet" : "starting…";
    $("node-badge").className = `badge ${ready ? "ok" : state.peers > 0 ? "warn" : "neutral"}`;
    $("k-pubkey").textContent = state.pubkey || "–";
    $("k-service").textContent = state.wsAddr ? `${state.wsAddr} (${state.peers} peer${state.peers === 1 ? "" : "s"} connected)` : "–";
    if (s && s.channel) {
      $("k-channel").innerHTML = `${badge(s.channel.state, channelKind(s.channel))} <span class="mono tiny">${esc(shortHash(s.channel.channel_id, 12))}</span>`;
    } else {
      $("k-channel").innerHTML = s && s.needsFunding ? "waiting for testnet CKB" : "not opened yet";
    }
    $("k-address").textContent = (s && s.address) || "–";
    $("k-balance").textContent = s ? `${ckb(s.balanceCkb)} CKB` : "–";
    $("k-received").textContent = s && s.channel ? `${ckb(Number(s.channel.remote_balance) / 1e8)} CKB` : "–";
    $("k-pool").textContent = s && s.pool && s.pool.length ? s.pool.map((p) => `${p.unused} of ${p.total} × ${ckb(p.amount_ckb)} CKB`).join(" · ") : "–";

    const actions = [];
    if (s && s.registered && s.needsFunding && !(s.faucet && s.faucet.txHash)) {
      actions.push(`<button id="faucet-btn" ${state.faucetBusy ? "disabled" : ""}>${state.faucetBusy ? "Requesting…" : "Get 10,000 test CKB"}</button>`);
    }
    if (s && s.registered && !s.needsFunding && !s.channel) {
      actions.push(`<button id="channel-btn" class="secondary" ${state.channelBusy ? "disabled" : ""}>${state.channelBusy ? "Opening…" : "Open the channel now"}</button>`);
    }
    $("node-actions").innerHTML = actions.join("");
    const fb = $("faucet-btn");
    if (fb) fb.onclick = claimFaucet;
    const cb = $("channel-btn");
    if (cb) cb.onclick = openChannelNow;
  }

  // payouts
  if (state.started) {
    const payouts = (s && s.payouts) || [];
    if (payouts.length === 0) {
      $("payouts-body").innerHTML = `<div class="empty">No payouts yet. When a PR you authored is merged and passes the team's rules, the payout appears here within a second or two.</div>`;
    } else {
      $("payouts-body").innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>#</th><th>Pull request</th><th>Amount</th><th>Status</th><th>Payment hash</th><th>When</th></tr></thead>
        <tbody>${payouts
          .map(
            (p) => `<tr>
          <td class="mono">${p.id}</td>
          <td>${p.repo ? `${esc(p.repo)}#${p.pr_number}` : "–"}</td>
          <td>${ckb(p.amount_ckb)} CKB</td>
          <td>${payoutBadge(p.status)}${p.error ? `<div class="tiny muted">${esc(p.error)}</div>` : ""}</td>
          <td class="mono tiny">${esc(shortHash(p.payment_hash, 10))}</td>
          <td class="small" title="${esc(p.created_at)}">${esc(timeAgo(p.created_at))}</td>
        </tr>`,
          )
          .join("")}</tbody></table></div>`;
    }
  }
}

// ---------- boot ----------
$("login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const login = $("login-input").value.trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) {
    state.error = "Enter a GitHub username (letters, digits and hyphens).";
    render();
    return;
  }
  state.error = null;
  startNode(login);
});

const saved = localStorage.getItem("tally.login");
if (saved && crossOriginIsolated) {
  $("login-input").value = saved;
  startNode(saved);
}
setInterval(refresh, 3000);
render();
