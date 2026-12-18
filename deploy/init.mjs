// First-start setup for the Tally service node (fnn v0.10.1). Safe to run on every start.
//  1. creates the node's CKB key BEFORE fnn first runs (fnn encrypts ckb/key in place afterwards)
//  2. asks the public testnet faucet for CKB the first time
//  3. writes config.yml from the bundled testnet config with the Tally changes
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

const DATA = process.env.FNN_DATA || "/data";
const BUNDLED = process.env.FNN_BUNDLED_CONFIG || "/opt/fnn/config/testnet/config.yml";
const FAUCET_URL = process.env.FAUCET_URL || "https://faucet-api.nervos.org/claim_events";

mkdirSync(join(DATA, "ckb"), { recursive: true });
const keyPath = join(DATA, "ckb", "key");
const addrPath = join(DATA, "address.txt");

if (!existsSync(keyPath)) {
  const { SignerCkbPrivateKey, ClientPublicTestnet } = await import("@ckb-ccc/core");
  const priv = randomBytes(32).toString("hex"); // no 0x prefix, as fnn expects
  const signer = new SignerCkbPrivateKey(new ClientPublicTestnet(), "0x" + priv);
  const address = await signer.getRecommendedAddress();
  writeFileSync(keyPath, priv); // exactly 64 hex chars, no newline
  chmodSync(keyPath, 0o600);
  writeFileSync(addrPath, address + "\n");
  console.log(`[init] created a new testnet CKB key. Service node address: ${address}`);
  try {
    const res = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }),
      signal: AbortSignal.timeout(20000),
    });
    console.log(`[init] faucet claim for 10000 CKB: HTTP ${res.status}`);
  } catch (err) {
    console.log(`[init] faucet claim failed (${err.message}). Claim 10000 CKB for ${address} by hand.`);
  }
} else {
  console.log(`[init] using existing key. Service node address: ${existsSync(addrPath) ? readFileSync(addrPath, "utf8").trim() : "(see address.txt)"}`);
}

// config.yml: plain text edits on purpose. Hex values like 0x6c67... must not go through a YAML parser.
let cfg = readFileSync(BUNDLED, "utf8");
const swap = (from, to) => {
  if (!cfg.includes(from)) throw new Error(`bundled config.yml changed upstream, cannot find: ${from}`);
  cfg = cfg.replace(from, to);
};
// The WebSocket listener and the RPC stay on 127.0.0.1: only the Tally app talks to them. The app passes
// browser WebSocket connections through to port 8249, so nothing else needs to be public.
swap('listening_addr: "/ip4/0.0.0.0/tcp/8228"', 'listening_addr: "/ip4/0.0.0.0/tcp/8248"\n  listening_addrs:\n    - "/ip4/127.0.0.1/tcp/8249/ws"\n  announced_node_name: "tally-service"');
swap("announce_listening_addr: true", "announce_listening_addr: false");
// The RPC has no authentication, so it must never be reachable from outside the container.
swap('listening_addr: "127.0.0.1:8227"', 'listening_addr: "127.0.0.1:8247"');
writeFileSync(join(DATA, "config.yml"), cfg);
console.log("[init] wrote config.yml (p2p 8248, websocket 8249 and rpc 8247 (the last two on 127.0.0.1))");
