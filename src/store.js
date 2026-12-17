// SQLite persistence (Node's built-in node:sqlite). One file, plain tables, no ORM.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { GENESIS_PREV, hashEntry } from "./chain.js";

export class Store {
  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS log (
        seq INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        prev TEXT NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prs (
        repo TEXT NOT NULL,
        number INTEGER NOT NULL,
        author TEXT,
        title TEXT,
        url TEXT,
        merged_at TEXT,
        merge_commit_sha TEXT,
        diff_hash TEXT,
        changed_lines INTEGER,
        size_label TEXT,
        amount INTEGER,
        status TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (repo, number)
      );
      CREATE TABLE IF NOT EXISTS payouts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT,
        pr_number INTEGER,
        login TEXT NOT NULL,
        amount INTEGER NOT NULL,
        status TEXT NOT NULL,
        payment_hash TEXT,
        invoice TEXT,
        error TEXT,
        fee INTEGER,
        duration_ms INTEGER,
        pubkey TEXT,
        veto_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pubkey TEXT NOT NULL,
        login TEXT NOT NULL,
        payment_hash TEXT NOT NULL UNIQUE,
        invoice TEXT NOT NULL,
        amount INTEGER NOT NULL,
        size TEXT,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS contributors (
        login TEXT PRIMARY KEY,
        pubkey TEXT NOT NULL,
        address TEXT,
        lock_script TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close() {
    this.db.close();
  }

  // ---- hash-chained log ----
  appendLog(type, data) {
    const last = this.db.prepare("SELECT seq, hash FROM log ORDER BY seq DESC LIMIT 1").get();
    const entry = {
      seq: last ? last.seq + 1 : 1,
      ts: new Date().toISOString(),
      type,
      data,
    };
    const prev = last ? last.hash : GENESIS_PREV;
    entry.prev = prev;
    entry.hash = hashEntry(entry, prev);
    this.db
      .prepare("INSERT INTO log (seq, ts, type, data, prev, hash) VALUES (?, ?, ?, ?, ?, ?)")
      .run(entry.seq, entry.ts, entry.type, JSON.stringify(entry.data), entry.prev, entry.hash);
    return entry;
  }

  getLog() {
    return this.db
      .prepare("SELECT seq, ts, type, data, prev, hash FROM log ORDER BY seq ASC")
      .all()
      .map((r) => ({ seq: r.seq, ts: r.ts, type: r.type, data: JSON.parse(r.data), prev: r.prev, hash: r.hash }));
  }

  // ---- key/value ----
  getKv(key) {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
    return row ? JSON.parse(row.value) : null;
  }

  setKv(key, value) {
    this.db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  // ---- PRs ----
  savePr(pr) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO prs (repo, number, author, title, url, merged_at, merge_commit_sha, diff_hash, changed_lines, size_label, amount, status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo, number) DO UPDATE SET
           author=excluded.author, title=excluded.title, url=excluded.url, merged_at=excluded.merged_at,
           merge_commit_sha=excluded.merge_commit_sha, diff_hash=excluded.diff_hash, changed_lines=excluded.changed_lines,
           size_label=excluded.size_label, amount=excluded.amount, status=excluded.status, note=excluded.note, updated_at=excluded.updated_at`,
      )
      .run(pr.repo, pr.number, pr.author ?? null, pr.title ?? null, pr.url ?? null, pr.merged_at ?? null, pr.merge_commit_sha ?? null, pr.diff_hash ?? null, pr.changed_lines ?? null, pr.size_label ?? null, pr.amount ?? null, pr.status, pr.note ?? null, now, now);
  }

  getPr(repo, number) {
    return this.db.prepare("SELECT * FROM prs WHERE repo = ? AND number = ?").get(repo, number) ?? null;
  }

  listPrs(limit = 50) {
    return this.db.prepare("SELECT * FROM prs ORDER BY updated_at DESC LIMIT ?").all(limit);
  }

  // Diff hashes of PRs that were actually paid (have a paid payout).
  paidDiffHashes() {
    return this.db
      .prepare(
        `SELECT p.diff_hash AS diffHash, p.repo AS repo, p.number AS prNumber
         FROM prs p WHERE p.diff_hash IS NOT NULL AND EXISTS (
           SELECT 1 FROM payouts y WHERE y.repo = p.repo AND y.pr_number = p.number AND y.status = 'paid'
         )`,
      )
      .all()
      .map((r) => ({ diffHash: r.diffHash, repo: r.repo, prNumber: r.prNumber }));
  }

  // ---- payouts ----
  createPayout(p) {
    const now = new Date().toISOString();
    const r = this.db
      .prepare(
        `INSERT INTO payouts (repo, pr_number, login, amount, status, veto_until, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.repo ?? null, p.pr_number ?? null, p.login, p.amount, p.status, p.veto_until ?? null, now, now);
    return this.getPayout(Number(r.lastInsertRowid));
  }

  updatePayout(id, fields) {
    const allowed = ["status", "payment_hash", "invoice", "error", "fee", "duration_ms", "pubkey", "veto_until"];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (keys.length === 0) return this.getPayout(id);
    const sets = keys.map((k) => `${k} = ?`).join(", ");
    this.db.prepare(`UPDATE payouts SET ${sets}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), new Date().toISOString(), id);
    return this.getPayout(id);
  }

  getPayout(id) {
    return this.db.prepare("SELECT * FROM payouts WHERE id = ?").get(id) ?? null;
  }

  listPayouts(limit = 100) {
    return this.db.prepare("SELECT * FROM payouts ORDER BY id DESC LIMIT ?").all(limit);
  }

  listPayoutsFor(login) {
    return this.db.prepare("SELECT * FROM payouts WHERE lower(login) = lower(?) ORDER BY id DESC LIMIT 100").all(login);
  }

  // Payouts that still need an attempt (due, or waiting for the contributor's invoice pool).
  pendingPayouts() {
    return this.db.prepare("SELECT * FROM payouts WHERE status IN ('due', 'awaiting_contributor') ORDER BY id ASC").all();
  }

  // Amount already paid (or in flight) to a contributor since a UTC timestamp.
  paidToLoginSince(login, sinceIso) {
    const r = this.db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payouts WHERE lower(login) = lower(?) AND status IN ('paid', 'due', 'awaiting_contributor', 'paying') AND created_at >= ?")
      .get(login, sinceIso);
    return Number(r.total);
  }

  // Amount already paid (or in flight) across the channel, all time.
  totalCommitted() {
    const r = this.db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payouts WHERE status IN ('paid', 'due', 'awaiting_contributor', 'paying')").get();
    return Number(r.total);
  }

  // ---- invoices (the contributor's pre-created pool) ----
  addInvoice(inv) {
    this.db
      .prepare(
        `INSERT INTO invoices (pubkey, login, payment_hash, invoice, amount, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(payment_hash) DO UPDATE SET login = excluded.login, pubkey = excluded.pubkey`,
      )
      .run(inv.pubkey, inv.login, inv.payment_hash, inv.invoice, inv.amount, inv.size ?? null, new Date().toISOString());
  }

  // One unused invoice of the exact amount for this contributor's node.
  takeUnusedInvoice(pubkey, amount) {
    return this.db.prepare("SELECT * FROM invoices WHERE pubkey = ? AND amount = ? AND used = 0 ORDER BY id ASC LIMIT 1").get(pubkey, amount) ?? null;
  }

  markInvoiceUsed(paymentHash) {
    this.db.prepare("UPDATE invoices SET used = 1 WHERE payment_hash = ?").run(paymentHash);
  }

  listInvoicesFor(login) {
    return this.db.prepare("SELECT payment_hash, amount, size, used, created_at FROM invoices WHERE lower(login) = lower(?) ORDER BY id DESC LIMIT 200").all(login);
  }

  poolSummaryFor(login) {
    return this.db
      .prepare("SELECT amount, COUNT(*) AS total, SUM(CASE WHEN used = 0 THEN 1 ELSE 0 END) AS unused FROM invoices WHERE lower(login) = lower(?) GROUP BY amount ORDER BY amount")
      .all(login)
      .map((r) => ({ amount: Number(r.amount), total: Number(r.total), unused: Number(r.unused) }));
  }

  // ---- contributors ----
  setContributor(login, pubkey, address, lockScript) {
    this.db
      .prepare(
        `INSERT INTO contributors (login, pubkey, address, lock_script, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET pubkey = excluded.pubkey, address = excluded.address, lock_script = excluded.lock_script, updated_at = excluded.updated_at`,
      )
      .run(login, pubkey, address, JSON.stringify(lockScript), new Date().toISOString());
  }

  getContributor(login) {
    return this.db.prepare("SELECT * FROM contributors WHERE lower(login) = lower(?)").get(login) ?? null;
  }

  getContributorByPubkey(pubkey) {
    return this.db.prepare("SELECT * FROM contributors WHERE pubkey = ?").get(pubkey) ?? null;
  }

  listContributors() {
    return this.db.prepare("SELECT * FROM contributors ORDER BY updated_at DESC").all();
  }
}
