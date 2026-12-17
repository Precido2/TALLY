// libp2p peer id for a Fiber node: base58(0x12 0x20 + sha256(compressed pubkey)).
// Used to build the WebSocket multiaddr browsers connect to.
import { createHash } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

export function peerId(pubkeyHex) {
  const pub = Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex");
  if (pub.length !== 33) throw new Error("expected a 33-byte compressed pubkey");
  const digest = createHash("sha256").update(pub).digest();
  return base58(Buffer.concat([Buffer.from([0x12, 0x20]), digest]));
}
