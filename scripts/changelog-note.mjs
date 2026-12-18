// Prints the last N commit subjects (default 10) for release notes.
// Usage: node scripts/changelog-note.mjs [count]
import { execFileSync } from "node:child_process";

const count = Number(process.argv[2] || 10);
if (!Number.isInteger(count) || count < 1) {
  console.error("count must be a positive whole number");
  process.exit(1);
}

const out = execFileSync("git", ["log", "-n", String(count), "--pretty=format:- %s"], { encoding: "utf8" });
console.log(out.trim());
