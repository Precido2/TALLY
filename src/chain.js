// Hash-chained decision log.
// Each entry stores the SHA-256 of the previous entry's hash plus its own content.
// The /verify page recomputes the same formula in the browser with WebCrypto.
import { createHash } from "node:crypto";

export const GENESIS_PREV = "0".repeat(64);

// The exact bytes that are hashed for one entry. Keep this in sync with public/js/verify.js.
export function canonicalEntry(entry) {
  return JSON.stringify({ seq: entry.seq, ts: entry.ts, type: entry.type, data: entry.data });
}

export function hashEntry(entry, prev) {
  return createHash("sha256").update(prev + "\n" + canonicalEntry(entry)).digest("hex");
}

// Verifies a list of stored entries (seq, ts, type, data, prev, hash).
// Returns { ok, count, brokenAt } where brokenAt is the 1-based index of the first bad entry.
export function verifyChain(entries) {
  let prev = GENESIS_PREV;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const expected = hashEntry(e, prev);
    if (e.seq !== i + 1 || e.prev !== prev || e.hash !== expected) {
      return { ok: false, count: entries.length, brokenAt: i + 1, reason: e.prev !== prev ? "previous hash mismatch" : e.hash !== expected ? "content hash mismatch" : "sequence gap" };
    }
    prev = e.hash;
  }
  return { ok: true, count: entries.length, brokenAt: null, head: prev };
}
