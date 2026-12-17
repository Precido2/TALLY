// /verify: re-computes the hash chain in the browser with WebCrypto and shows OK or the first broken entry.
import { esc, ckb, fmtTime, shortHash, highlightNav } from "/js/common.js";

highlightNav();
const $ = (id) => document.getElementById(id);
const GENESIS_PREV = "0".repeat(64);

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function canonical(e) {
  return JSON.stringify({ seq: e.seq, ts: e.ts, type: e.type, data: e.data });
}

async function verify(entries) {
  let prev = GENESIS_PREV;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const expected = await sha256Hex(prev + "\n" + canonical(e));
    if (e.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: `entry #${i + 1} has sequence number ${e.seq}`, expected, prev };
    if (e.prev !== prev) return { ok: false, brokenAt: i + 1, reason: `entry #${i + 1} points at a different previous hash than entry #${i}`, expected, prev };
    if (e.hash !== expected) return { ok: false, brokenAt: i + 1, reason: `entry #${i + 1} content does not match its hash`, expected, prev };
    prev = e.hash;
  }
  return { ok: true, count: entries.length, head: prev };
}

function summarize(e) {
  const d = e.data || {};
  switch (e.type) {
    case "genesis":
      return `Log started for ${esc(d.team || "the team")}.`;
    case "evaluation": {
      const verdict = d.passed ? `<span class="badge ok">passed</span>` : `<span class="badge bad">rejected</span>`;
      const price = d.passed ? ` · size ${esc(d.size_label)} · ${ckb(d.amount_ckb)} CKB` : "";
      const checks = (d.checks || [])
        .map((c) => `<li><span class="mark ${c.ok ? "ok" : "bad"}">${c.ok ? "✓" : "✗"}</span><span class="rule">${esc(c.rule)}</span><span>${esc(c.detail)}</span></li>`)
        .join("");
      return `<div><strong>PR ${esc(d.repo)}#${d.pr}</strong> by @${esc(d.author)} — ${verdict}${price}${d.title ? ` <span class="muted">· ${esc(d.title)}</span>` : ""}</div><ul class="checks">${checks}</ul>`;
    }
    case "payout_scheduled":
      return `Payout #${d.payout_id} scheduled: ${ckb(d.amount_ckb)} CKB to @${esc(d.to)} for ${esc(d.repo)}#${d.pr}${d.veto_window_minutes ? ` — veto window ${d.veto_window_minutes} min, closes ${esc(fmtTime(d.veto_until))}` : " — instant"}.`;
    case "payout_waiting":
      return `Payout #${d.payout_id} (${ckb(d.amount_ckb)} CKB to @${esc(d.to)}) is waiting: ${esc(d.reason)}.`;
    case "payout_due":
      return `Payout #${d.payout_id} is due: ${esc(d.note || "")}.`;
    case "payout":
      return `<strong>Paid ${ckb(d.amount_ckb)} CKB to @${esc(d.to)}</strong> for ${esc(d.repo)}#${d.pr} — payment hash <code>${esc(shortHash(d.payment_hash, 12))}</code>${d.duration_ms != null ? `, settled in ${d.duration_ms} ms` : ""}${d.fee_shannons != null ? `, fee ${d.fee_shannons} shannons` : ""}.`;
    case "payout_failed":
      return `Payout #${d.payout_id} to @${esc(d.to)} failed: ${esc(d.error || "unknown error")}.`;
    case "payout_vetoed":
      return `Payout #${d.payout_id} to @${esc(d.to)} (${ckb(d.amount_ckb)} CKB) was vetoed by ${esc(d.by)}.`;
    case "payout_retry":
      return `Payout #${d.payout_id} to @${esc(d.to)} was retried by the admin.`;
    case "channel_opening":
      return `Service node opened a ${ckb(d.amount_ckb)} CKB channel to browser node <code>${esc(shortHash(d.pubkey, 10))}</code>.`;
    case "config_change":
      return `Rules changed: ${(d.changes || []).map((c) => `<code>${esc(c.key)}</code>`).join(", ")}.`;
    default:
      return `<code>${esc(JSON.stringify(d).slice(0, 300))}</code>`;
  }
}

function renderLog(entries) {
  if (entries.length === 0) {
    $("log-card").innerHTML = `<div class="empty">The log is empty.</div>`;
    return;
  }
  $("log-card").innerHTML = entries
    .slice()
    .reverse()
    .map(
      (e) => `<div class="log-entry">
      <div class="head"><span class="seq">#${e.seq}</span><span class="type">${esc(e.type)}</span><span class="muted small">${esc(fmtTime(e.ts))}</span></div>
      <div class="body">${summarize(e)}</div>
      <div class="hash">hash ${esc(e.hash)}</div>
    </div>`,
    )
    .join("");
}

async function run(tamper = false) {
  $("result").innerHTML = `<div class="note info">Fetching the log and recomputing every hash in your browser…</div>`;
  try {
    const res = await fetch("/api/log", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { entries } = await res.json();
    let working = entries;
    let tampered = false;
    if (tamper && entries.length > 0) {
      // Only a local copy is changed. The server's log is untouched.
      working = JSON.parse(JSON.stringify(entries));
      const target = working[Math.max(0, working.length - 2)];
      if (target.data && typeof target.data === "object") target.data.tampered = "this field was added in your browser's copy only";
      tampered = true;
    }
    const r = await verify(working);
    if (r.ok) {
      $("result").innerHTML = `<div class="note ok"><strong>Chain OK.</strong> ${r.count} entr${r.count === 1 ? "y" : "ies"} verified in your browser. Head hash: <span class="mono">${esc(r.head)}</span></div>`;
    } else {
      $("result").innerHTML = `<div class="note bad"><strong>Chain broken at entry #${r.brokenAt}.</strong> ${esc(r.reason)}.${tampered ? " (This is the local tampering simulation: the extra field was added to a copy in your browser only. The server's log is unchanged — press “Re-fetch and verify again” to see it verify.)" : ""}</div>`;
    }
    renderLog(working);
  } catch (err) {
    $("result").innerHTML = `<div class="note bad"><strong>Could not verify.</strong> ${esc(err.message)}</div>`;
  }
}

$("reverify-btn").onclick = () => run(false);
$("tamper-btn").onclick = () => run(true);
run(false);
