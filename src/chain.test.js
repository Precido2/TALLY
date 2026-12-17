import test from "node:test";
import assert from "node:assert/strict";
import { GENESIS_PREV, hashEntry, verifyChain } from "./chain.js";

function makeChain(n) {
  const entries = [];
  let prev = GENESIS_PREV;
  for (let i = 1; i <= n; i++) {
    const e = { seq: i, ts: `2026-12-17T10:00:0${i}.000Z`, type: "evaluation", data: { pr: i, passed: i % 2 === 0 } };
    e.prev = prev;
    e.hash = hashEntry(e, prev);
    prev = e.hash;
    entries.push(e);
  }
  return entries;
}

test("an untouched chain verifies", () => {
  const entries = makeChain(5);
  const r = verifyChain(entries);
  assert.equal(r.ok, true);
  assert.equal(r.count, 5);
  assert.equal(r.head, entries[4].hash);
});

test("an empty chain verifies", () => {
  assert.deepEqual(verifyChain([]), { ok: true, count: 0, brokenAt: null, head: GENESIS_PREV });
});

test("editing an entry's content breaks verification at that entry", () => {
  const entries = makeChain(5);
  entries[2].data.passed = !entries[2].data.passed;
  const r = verifyChain(entries);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 3);
});

test("removing an entry breaks verification", () => {
  const entries = makeChain(5);
  entries.splice(1, 1);
  const r = verifyChain(entries);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 2);
});

test("re-hashing an edited entry without updating the next prev still breaks the chain", () => {
  const entries = makeChain(3);
  entries[0].data.passed = true;
  entries[0].hash = hashEntry(entries[0], GENESIS_PREV);
  const r = verifyChain(entries);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 2);
});

test("hash depends on the previous hash", () => {
  const e = { seq: 1, ts: "t", type: "x", data: {} };
  assert.notEqual(hashEntry(e, GENESIS_PREV), hashEntry(e, "f".repeat(64)));
});
