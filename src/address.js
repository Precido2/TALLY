// CKB address encoding (bech32m, full format) so the server can derive a browser node's
// funding address from the lock script that node_info reports. No dependencies.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;
const HASH_TYPES = { data: 0x00, type: 0x01, data1: 0x02, data2: 0x04 };

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(bytes, from, to, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const b of bytes) {
    acc = (acc << from) | b;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}

function encodeBech32m(hrp, bytes) {
  const data = convertBits(bytes, 8, 5, true);
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ BECH32M_CONST;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((mod >>> (5 * (5 - i))) & 31);
  return hrp + "1" + [...data, ...checksum].map((d) => CHARSET[d]).join("");
}

// Address for a lock script: { code_hash, hash_type, args }.
// Payload format 0x00 (full): code hash (32 bytes) + hash type (1 byte) + args.
export function addressFromLockScript(script, network = "testnet") {
  const hashType = HASH_TYPES[script.hash_type];
  if (hashType === undefined) throw new Error(`unknown hash_type ${script.hash_type}`);
  const codeHash = (script.code_hash || "").replace(/^0x/, "").toLowerCase();
  const args = (script.args || "").replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(codeHash)) throw new Error("bad code_hash");
  if (args.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(args)) throw new Error("bad args");
  const payload = [0x00, ...Buffer.from(codeHash, "hex"), hashType, ...Buffer.from(args, "hex")];
  return encodeBech32m(network === "mainnet" ? "ckb" : "ckt", payload);
}
