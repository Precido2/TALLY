// Tally HTTP server: pages, JSON API, GitHub webhook receiver, and background timers.
// Plain node:http, no framework. Run with: npm start
import http from "node:http";
import net from "node:net";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { Store } from "./store.js";
import { validateConfig, DEFAULT_CONFIG } from "./config.js";
import { GitHub, verifyWebhookSignature } from "./github.js";
import { FiberRpc, describeChannel, fromHex, CHANNEL_READY } from "./fiber.js";
import { Engine, MIN_ACCEPT_FUNDING } from "./engine.js";
import { addressFromLockScript } from "./address.js";
import { peerId } from "./peerid.js";
import { shannonsToCkb, SIZE_LABELS } from "./rules.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = join(ROOT, "public");
const NM_DIR = join(ROOT, "node_modules");

const env = process.env;
const PORT = Number(env.PORT || 8787);
const ON_VERCEL = Boolean(env.VERCEL);
// Vercel functions have a read-only filesystem except /tmp (ephemeral, per instance).
const DATA_DIR = env.DATA_DIR || (ON_VERCEL ? "/tmp/tally-data" : join(ROOT, "data"));
const FIBER_RPC_URL = env.FIBER_RPC_URL || "http://127.0.0.1:8247";
const CKB_RPC_URL = env.CKB_RPC_URL || "https://testnet.ckbapp.dev/";
const FAUCET_URL = env.FAUCET_URL || "https://faucet-api.nervos.org/claim_events";
const ADMIN_TOKEN = env.ADMIN_TOKEN || "";
const GITHUB_TOKEN = env.GITHUB_TOKEN || "";
const WEBHOOK_SECRET = env.GITHUB_WEBHOOK_SECRET || "";
const FIBER_WS_ADDR = env.FIBER_WS_ADDR || ""; // override, e.g. /dns4/demo.example.com/tcp/443/wss/p2p/<peer id>
// Public hostname browsers use to reach the Fiber WebSocket. The app passes WebSocket upgrades through to fnn
// (see below), so this is normally the same host as the site. Set PUBLIC_WS_HOST, or it is detected on Railway,
// Render and Fly. Browsers then use /dns4/<host>/tcp/443/wss/p2p/<peer id>.
const PUBLIC_WS_HOST = env.PUBLIC_WS_HOST || env.RAILWAY_PUBLIC_DOMAIN || env.RENDER_EXTERNAL_HOSTNAME || (env.FLY_APP_NAME ? `${env.FLY_APP_NAME}.fly.dev` : "");
const WS_UPSTREAM = env.FIBER_WS_UPSTREAM || "127.0.0.1:8249"; // fnn's WebSocket listener
const SWEEP_INTERVAL_MS = Number(env.SWEEP_INTERVAL_MS || 20000);

const log = (...a) => console.log(new Date().toISOString(), ...a);

const store = new Store(join(DATA_DIR, "tally.db"));
const fiber = new FiberRpc(FIBER_RPC_URL);
const github = new GitHub({ token: GITHUB_TOKEN, apiBase: env.GITHUB_API_URL || "https://api.github.com" });

// ---- config ----
if (!store.getKv("config")) {
  const seed = validateConfig({ ...DEFAULT_CONFIG, ...(env.TEAM_REPOS ? { repos: env.TEAM_REPOS.split(",").map((s) => s.trim()) } : {}), ...(env.TEAM_REVIEWERS ? { reviewers: env.TEAM_REVIEWERS.split(",").map((s) => s.trim()) } : {}) });
  if (!seed.ok) throw new Error("bad default config: " + seed.errors.join("; "));
  store.setKv("config", seed.config);
}
const getConfig = () => store.getKv("config");
if (store.getLog().length === 0) {
  store.appendLog("genesis", { message: "Tally decision log started", team: getConfig().teamName });
}

// ---- CKB balance cache ----
const balCache = new Map();
async function ckbBalance(lockScript) {
  const key = `${lockScript.code_hash}|${lockScript.hash_type}|${lockScript.args}`;
  const c = balCache.get(key);
  if (c && Date.now() - c.at < 5000) return c.v;
  const res = await fetch(CKB_RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "get_cells_capacity", params: [{ script: lockScript, script_type: "lock" }] }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json();
  const v = j.result ? fromHex(j.result.capacity) : 0;
  balCache.set(key, { at: Date.now(), v });
  return v;
}

async function balanceOfPubkey(pubkey) {
  const c = store.getContributorByPubkey(pubkey);
  if (!c || !c.lock_script) return 0;
  try {
    return await ckbBalance(JSON.parse(c.lock_script));
  } catch (err) {
    log("balance check failed:", err.message);
    return 0;
  }
}

const engine = new Engine({ store, github, fiber, getConfig, balanceOf: balanceOfPubkey, log });
engine.initialized = false;

// ---- helpers ----
function send(res, status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(text);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
}

function isAdmin(req) {
  if (!ADMIN_TOKEN) return false;
  const given = String(req.headers["x-admin-token"] || "");
  const a = Buffer.from(ADMIN_TOKEN);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function requireAdmin(req, res) {
  if (!ADMIN_TOKEN) {
    send(res, 503, { error: "Admin actions are disabled because ADMIN_TOKEN is not set on the server." });
    return false;
  }
  if (!isAdmin(req)) {
    send(res, 401, { error: "Admin token missing or wrong." });
    return false;
  }
  return true;
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon", ".png": "image/png", ".webmanifest": "application/manifest+json" };

function serveFile(res, path, cache = "no-store") {
  if (!existsSync(path) || !statSync(path).isFile()) {
    send(res, 404, "Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream", "Cache-Control": cache === "vendor" ? "public, max-age=3600" : "no-store" });
  res.end(readFileSync(path));
}

async function nodeStatus() {
  try {
    const [info, channels, peers] = await Promise.all([fiber.nodeInfo(), fiber.listChannels(true), fiber.listPeers()]);
    const chans = channels.map(describeChannel);
    const open = chans.filter((c) => c.state === CHANNEL_READY);
    const onchain = new Set();
    for (const c of chans) {
      if (c.funding_tx_hash) onchain.add(c.funding_tx_hash);
      if (c.shutdown_tx_hash) onchain.add(c.shutdown_tx_hash);
    }
    const paid = store.listPayouts(1000).filter((p) => p.status === "paid");
    return {
      ok: true,
      info: { version: info.version, pubkey: info.pubkey, node_name: info.node_name || null, peers_count: fromHex(info.peers_count || "0x0"), channel_count: fromHex(info.channel_count || "0x0") },
      channels: chans,
      peers: peers.peers || [],
      counters: {
        paymentsSent: paid.length,
        paidTotal: paid.reduce((s, p) => s + p.amount, 0),
        onchainTxs: onchain.size,
        channelsOpen: open.length,
        localBalance: open.reduce((s, c) => s + c.local_balance, 0),
        remoteBalance: open.reduce((s, c) => s + c.remote_balance, 0),
      },
      wsAddr: await serviceWsAddr(info.pubkey),
    };
  } catch (err) {
    return { ok: false, error: err.message, wsAddr: FIBER_WS_ADDR || null };
  }
}

let cachedPeerId = null;
async function serviceWsAddr(pubkey) {
  if (FIBER_WS_ADDR) return FIBER_WS_ADDR;
  try {
    if (!cachedPeerId) {
      if (!pubkey) pubkey = (await fiber.nodeInfo()).pubkey;
      cachedPeerId = peerId(pubkey);
    }
  } catch {
    return null;
  }
  if (PUBLIC_WS_HOST) return `/dns4/${PUBLIC_WS_HOST}/tcp/443/wss/p2p/${cachedPeerId}`;
  return `/ip4/127.0.0.1/tcp/8249/ws/p2p/${cachedPeerId}`;
}

// ---- API handlers ----
const api = {
  async config(req, res) {
    send(res, 200, { config: getConfig(), adminEnabled: Boolean(ADMIN_TOKEN), githubConfigured: Boolean(GITHUB_TOKEN), webhookConfigured: Boolean(WEBHOOK_SECRET), wsAddr: await serviceWsAddr(null) });
  },

  async saveConfig(req, res) {
    if (!requireAdmin(req, res)) return;
    const body = await readJson(req);
    const r = validateConfig(body);
    if (!r.ok) return send(res, 400, { error: r.errors.join(" "), errors: r.errors });
    const before = getConfig();
    const changes = [];
    for (const k of Object.keys(r.config)) {
      if (JSON.stringify(before[k]) !== JSON.stringify(r.config[k])) changes.push({ key: k, from: before[k], to: r.config[k] });
    }
    if (changes.length === 0) return send(res, 200, { config: before, changed: 0 });
    store.setKv("config", r.config);
    store.appendLog("config_change", { changes, by: "admin" });
    send(res, 200, { config: r.config, changed: changes.length });
  },

  async team(req, res) {
    const node = await nodeStatus();
    const cfg = getConfig();
    send(res, 200, {
      config: cfg,
      adminEnabled: Boolean(ADMIN_TOKEN),
      githubConfigured: Boolean(GITHUB_TOKEN),
      webhookConfigured: Boolean(WEBHOOK_SECRET),
      node,
      sweep: { last: engine.lastSweep, error: engine.lastSweepError },
      prs: store.listPrs(50).map((p) => ({ ...p, amount_ckb: p.amount != null ? shannonsToCkb(p.amount) : null })),
      payouts: store.listPayouts(100).map((p) => ({ ...p, amount_ckb: shannonsToCkb(p.amount), fee_ckb: p.fee != null ? p.fee / 1e8 : null })),
      contributors: store.listContributors().map((c) => ({ login: c.login, pubkey: c.pubkey, address: c.address, updated_at: c.updated_at })),
      logCount: store.getLog().length,
    });
  },

  async veto(req, res, id) {
    if (!requireAdmin(req, res)) return;
    const r = await engine.vetoPayout(Number(id), "admin");
    send(res, r.ok ? 200 : 409, r);
  },

  async retry(req, res, id) {
    if (!requireAdmin(req, res)) return;
    const r = await engine.retryPayout(Number(id));
    send(res, r.ok ? 200 : 409, r);
  },

  async sweepNow(req, res) {
    if (!requireAdmin(req, res)) return;
    await engine.sweep();
    send(res, 200, { ok: true, last: engine.lastSweep, error: engine.lastSweepError });
  },

  async log(req, res) {
    send(res, 200, { entries: store.getLog() });
  },

  async registerContributor(req, res) {
    const body = await readJson(req);
    const login = String(body.login || "").trim();
    const pubkey = String(body.pubkey || "").toLowerCase();
    const lockScript = body.lockScript;
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return send(res, 400, { error: "GitHub login looks wrong." });
    if (!/^0[23][0-9a-f]{64}$/.test(pubkey)) return send(res, 400, { error: "pubkey must be a 33-byte compressed hex key." });
    if (!lockScript || typeof lockScript !== "object") return send(res, 400, { error: "lockScript is required." });
    let address;
    try {
      address = addressFromLockScript(lockScript, "testnet");
    } catch (err) {
      return send(res, 400, { error: "lockScript is invalid: " + err.message });
    }
    const invoices = Array.isArray(body.invoices) ? body.invoices.slice(0, 200) : [];
    const good = [];
    for (const inv of invoices) {
      const hash = String(inv.payment_hash || "").toLowerCase();
      const invoice = String(inv.invoice || "");
      const amount = Number(inv.amount);
      if (!/^0x[0-9a-f]{64}$/.test(hash) || !/^fib[btd][0-9]*1[0-9a-z]+$/.test(invoice) || !Number.isInteger(amount) || amount <= 0 || amount > 1e12) continue;
      good.push({ pubkey, login, payment_hash: hash, invoice, amount, size: SIZE_LABELS.includes(inv.size) ? inv.size : null });
    }
    store.setContributor(login, pubkey, address, lockScript);
    for (const inv of good) store.addInvoice(inv);
    // Try to open the channel now (only if the browser node has enough testnet CKB); never block the response on it.
    engine.ensureChannel(pubkey).catch((err) => log(`channel for @${login}: ${err.message}`));
    engine.processDue().catch((err) => log("processDue:", err.message));
    send(res, 200, { ok: true, address, invoicesAccepted: good.length });
  },

  async contributor(req, res, login) {
    const c = store.getContributor(login);
    const wsAddr = await serviceWsAddr(null).catch(() => null);
    if (!c) return send(res, 200, { registered: false, login, wsAddr });
    const lockScript = JSON.parse(c.lock_script);
    let balance = 0;
    try {
      balance = await ckbBalance(lockScript);
    } catch (err) {
      log("balance:", err.message);
    }
    let channels = [];
    try {
      channels = (await fiber.listChannels(false)).map(describeChannel).filter((x) => x.pubkey === c.pubkey);
    } catch (err) {
      log("listChannels:", err.message);
    }
    const channel = channels.find((x) => x.state === CHANNEL_READY) || channels[0] || null;
    const faucet = store.getKv(`faucet:${c.address}`);
    send(res, 200, {
      registered: true,
      login: c.login,
      pubkey: c.pubkey,
      address: c.address,
      balance,
      balanceCkb: shannonsToCkb(balance),
      needsFunding: balance < MIN_ACCEPT_FUNDING,
      faucet,
      channel,
      wsAddr,
      pool: store.poolSummaryFor(c.login).map((p) => ({ ...p, amount_ckb: shannonsToCkb(p.amount) })),
      payouts: store.listPayoutsFor(c.login).map((p) => ({
        id: p.id,
        repo: p.repo,
        pr_number: p.pr_number,
        amount_ckb: shannonsToCkb(p.amount),
        status: p.status,
        payment_hash: p.payment_hash,
        fee_ckb: p.fee != null ? p.fee / 1e8 : null,
        duration_ms: p.duration_ms,
        error: p.error,
        created_at: p.created_at,
      })),
      serverTime: new Date().toISOString(),
    });
  },

  async faucet(req, res, login) {
    const c = store.getContributor(login);
    if (!c) return send(res, 404, { error: "Register the browser node first." });
    const lockScript = JSON.parse(c.lock_script);
    const balance = await ckbBalance(lockScript).catch(() => 0);
    if (balance >= MIN_ACCEPT_FUNDING) return send(res, 200, { ok: true, alreadyFunded: true, balanceCkb: shannonsToCkb(balance) });
    const key = `faucet:${c.address}`;
    const prev = store.getKv(key);
    if (prev && prev.txHash) return send(res, 200, { ok: true, pending: true, ...prev });
    const r = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: c.address, amount: "10000" } }),
      signal: AbortSignal.timeout(20000),
    });
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    if (!r.ok || !data?.data) {
      return send(res, 502, { error: `Faucet said HTTP ${r.status}: ${text.slice(0, 200)}` });
    }
    const attrs = data.data.attributes || {};
    const rec = { claimedAt: new Date().toISOString(), status: attrs.status, txHash: attrs.txHash || null };
    store.setKv(key, rec);
    balCache.delete(`${lockScript.code_hash}|${lockScript.hash_type}|${lockScript.args}`);
    send(res, 200, { ok: true, pending: !rec.txHash, ...rec });
  },

  async openChannel(req, res, login) {
    const c = store.getContributor(login);
    if (!c) return send(res, 404, { error: "Register the browser node first." });
    try {
      engine.lastOpenAttempt.delete(c.pubkey);
      const channels = await engine.ensureChannel(c.pubkey);
      send(res, 200, { ok: true, channels });
    } catch (err) {
      send(res, 409, { ok: false, error: err.message });
    }
  },
};

// ---- webhook ----
async function handleWebhook(req, res) {
  const raw = await readBody(req, 5_000_000);
  if (!WEBHOOK_SECRET) return send(res, 503, { error: "GITHUB_WEBHOOK_SECRET is not set" });
  if (!verifyWebhookSignature(WEBHOOK_SECRET, raw, req.headers["x-hub-signature-256"])) {
    return send(res, 401, { error: "bad signature" });
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return send(res, 400, { error: "bad JSON" });
  }
  const event = req.headers["x-github-event"];
  const repo = payload.repository?.full_name;
  const after = (fn, delay = 1500) => setTimeout(() => fn().catch((err) => log("webhook job:", err.message)), delay);
  if (event === "ping") return send(res, 200, { ok: true, pong: true });
  if (event === "pull_request" && payload.action === "closed" && payload.pull_request?.merged) {
    const number = payload.number || payload.pull_request?.number;
    log(`webhook: ${repo}#${number} merged`);
    after(() => engine.evaluatePull(repo, number), 2000);
  } else if (event === "pull_request_review" && payload.action === "submitted") {
    const number = payload.pull_request?.number;
    if (number && payload.pull_request?.merged) after(() => engine.evaluatePull(repo, number), 500);
  } else if (event === "check_suite" && payload.action === "completed") {
    after(() => engine.sweep(), 1500);
  } else if (event === "push") {
    after(() => engine.sweep(), 3000);
  }
  send(res, 200, { ok: true });
}

// ---- router ----
async function handler(req, res) {
  // Cross-origin isolation is required for the contributor page's browser Fiber node (SharedArrayBuffer).
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");

  // On Vercel the rewrite in vercel.json passes the originally requested path as ?__p=, because the
  // function can otherwise see the rewritten URL (/api/index) instead of the real one.
  if (ON_VERCEL) {
    const u = new URL(req.url, "http://localhost");
    if (u.searchParams.has("__p")) {
      const orig = "/" + u.searchParams.get("__p");
      u.searchParams.delete("__p");
      const qs = u.searchParams.toString();
      req.url = orig + (qs ? "?" + qs : "");
    } else if (u.pathname === "/api/index") {
      req.url = "/";
    }
  }
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;
  const method = req.method;

  try {
    if (method === "POST" && path === "/webhooks/github") return await handleWebhook(req, res);

    if (path.startsWith("/api/")) {
      if (method === "GET" && path === "/api/health") return send(res, 200, { ok: true });
      if (method === "GET" && path === "/api/config") return await api.config(req, res);
      if (method === "PUT" && path === "/api/config") return await api.saveConfig(req, res);
      if (method === "GET" && path === "/api/team") return await api.team(req, res);
      if (method === "GET" && path === "/api/log") return await api.log(req, res);
      if (method === "POST" && path === "/api/sweep") return await api.sweepNow(req, res);
      if (method === "POST" && path === "/api/contributors/register") return await api.registerContributor(req, res);
      let m;
      if ((m = /^\/api\/payouts\/(\d+)\/veto$/.exec(path)) && method === "POST") return await api.veto(req, res, m[1]);
      if ((m = /^\/api\/payouts\/(\d+)\/retry$/.exec(path)) && method === "POST") return await api.retry(req, res, m[1]);
      if ((m = /^\/api\/contributors\/([A-Za-z0-9-]+)$/.exec(path)) && method === "GET") return await api.contributor(req, res, m[1]);
      if ((m = /^\/api\/contributors\/([A-Za-z0-9-]+)\/faucet$/.exec(path)) && method === "POST") return await api.faucet(req, res, m[1]);
      if ((m = /^\/api\/contributors\/([A-Za-z0-9-]+)\/channel$/.exec(path)) && method === "POST") return await api.openChannel(req, res, m[1]);
      return send(res, 404, { error: "unknown API route" });
    }

    if (method !== "GET" && method !== "HEAD") return send(res, 405, "Method not allowed");

    // pages
    const pages = { "/": "index.html", "/team": "team.html", "/contributor": "contributor.html", "/verify": "verify.html", "/log": "verify.html", "/how-to-use": "how-to-use.html", "/simulator": "simulator.html", "/pricing": "pricing.html", "/faq": "faq.html", "/self-host": "self-host.html", "/activity": "activity.html", "/how-it-works": "how-it-works.html", "/hosting": "hosting.html", "/favicon.svg": "favicon.svg", "/favicon.ico": "favicon.ico" };
    if (pages[path]) return serveFile(res, join(PUBLIC_DIR, pages[path]));

    // vendor files served straight from node_modules
    if (path === "/vendor/fiber-js.js") return serveFile(res, join(NM_DIR, "@nervosnetwork/fiber-js/dist/index.js"), "vendor");
    if (path.startsWith("/vendor/yaml/")) {
      const rel = normalize(path.slice("/vendor/yaml/".length));
      if (rel.startsWith("..")) return send(res, 400, "bad path");
      return serveFile(res, join(NM_DIR, "yaml/browser", rel), "vendor");
    }

    // static assets in public/
    if (path.startsWith("/js/") || path.startsWith("/css/") || path.startsWith("/assets/")) {
      const rel = normalize(path.slice(1));
      if (rel.startsWith("..")) return send(res, 400, "bad path");
      return serveFile(res, join(PUBLIC_DIR, rel));
    }

    if (!res.headersSent && (req.headers.accept || "").includes("text/html")) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(readFileSync(join(PUBLIC_DIR, "404.html")));
      return;
    }
    send(res, 404, "Not found");
  } catch (err) {
    log("request error:", err.stack || err.message);
    if (!res.headersSent) send(res, err.status || 500, { error: err.message || "internal error" });
    else res.end();
  }
}

const server = http.createServer(handler);

// Browser Fiber nodes dial the service node over WebSocket. Hosts that give you one public address (Railway, Render,
// Fly, a single tunnel) can only reach this app, so it passes WebSocket upgrades straight through to fnn's listener.
server.on("upgrade", (req, socket, head) => {
  const [host, port] = WS_UPSTREAM.split(":");
  const upstream = net.connect(Number(port), host, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    upstream.write(raw + "\r\n");
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  const close = () => { socket.destroy(); upstream.destroy(); };
  upstream.on("error", close);
  socket.on("error", close);
  upstream.on("close", close);
  socket.on("close", close);
});

// ---- timers ----
if (!ON_VERCEL) {
  let processing = false;
  async function tickDue() {
    if (processing) return;
    processing = true;
    try {
      await engine.processDue();
    } catch (err) {
      log("processDue:", err.message);
    } finally {
      processing = false;
    }
  }
  setInterval(tickDue, 5000);
  if (GITHUB_TOKEN) {
    setInterval(() => engine.sweep().catch((err) => log("sweep:", err.message)), SWEEP_INTERVAL_MS);
    setTimeout(() => engine.sweep().catch((err) => log("sweep:", err.message)), 3000);
  }

  server.listen(PORT, () => {
    log(`Tally listening on http://localhost:${PORT}`);
    log(`  admin actions: ${ADMIN_TOKEN ? "enabled" : "DISABLED (set ADMIN_TOKEN)"}; github: ${GITHUB_TOKEN ? "configured" : "not configured"}; webhook secret: ${WEBHOOK_SECRET ? "set" : "not set"}`);
    fiber
      .nodeInfo()
      .then((i) => log(`  fiber service node: ${i.node_name || "(unnamed)"} ${i.pubkey.slice(0, 16)}… peers=${fromHex(i.peers_count || "0x0")} channels=${fromHex(i.channel_count || "0x0")}`))
      .catch((err) => log(`  fiber service node NOT reachable at ${FIBER_RPC_URL}: ${err.message}`));
  });

}

export { server, store, engine, handler };
export default handler;
