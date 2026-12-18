// Prints release-note lines from "type: message" commit subjects, grouped by type.
// Usage: git log --format=%s v1..v2 | node scripts/release-notes.mjs
import { createInterface } from "node:readline";

const groups = new Map();
const rl = createInterface({ input: process.stdin });

for await (const line of rl) {
  const m = /^(\w+): (.+)$/.exec(line.trim());
  if (!m) continue;
  const [, type, message] = m;
  if (!groups.has(type)) groups.set(type, []);
  groups.get(type).push(message);
}

for (const [type, messages] of groups) {
  console.log(`## ${type}`);
  for (const message of messages) console.log(`- ${message}`);
  console.log("");
}
