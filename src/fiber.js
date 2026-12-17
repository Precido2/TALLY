// Minimal JSON-RPC client for the Tally service node (fnn v0.10.1) and helpers.
// The service node exposes HTTP JSON-RPC on 127.0.0.1:8247 and a WebSocket listener on :8249.

export const toHex = (n) => "0x" + BigInt(n).toString(16);
export const fromHex = (h) => Number(BigInt(h));
export const CKB = 100_000_000;

export class FiberRpc {
  constructor(url) {
    this.url = url;
    this.id = 0;
  }

  async call(method, params = [], timeoutMs = 30000) {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(`${method}: ${body.error.message || JSON.stringify(body.error)}`);
    return body.result;
  }

  nodeInfo() {
    return this.call("node_info", []);
  }

  listPeers() {
    return this.call("list_peers", []);
  }

  async listChannels(includeClosed = false) {
    const r = await this.call("list_channels", [{ include_closed: includeClosed }]);
    return r.channels || [];
  }

  openChannel({ pubkey, amountShannons, isPublic = false }) {
    return this.call("open_channel", [{ pubkey, funding_amount: toHex(amountShannons), public: isPublic }]);
  }

  abandonChannel(channelId) {
    return this.call("abandon_channel", [{ channel_id: channelId }]);
  }

  sendPayment({ invoice, maxFeeAmount }) {
    const p = { invoice };
    if (maxFeeAmount) p.max_fee_amount = toHex(maxFeeAmount);
    return this.call("send_payment", [p]);
  }

  getPayment(paymentHash) {
    return this.call("get_payment", [{ payment_hash: paymentHash }]);
  }
}

// Normalises a channel from list_channels into plain numbers and strings.
export function describeChannel(c) {
  return {
    channel_id: c.channel_id,
    pubkey: c.pubkey,
    state: c.state?.state_name,
    state_flags: c.state?.state_flags,
    is_public: c.is_public,
    local_balance: fromHex(c.local_balance || "0x0"),
    remote_balance: fromHex(c.remote_balance || "0x0"),
    offered_tlc_balance: fromHex(c.offered_tlc_balance || "0x0"),
    received_tlc_balance: fromHex(c.received_tlc_balance || "0x0"),
    channel_outpoint: c.channel_outpoint || null,
    funding_tx_hash: c.channel_outpoint ? "0x" + c.channel_outpoint.slice(2, 66) : null,
    shutdown_tx_hash: c.shutdown_transaction_hash || null,
    created_at: fromHex(c.created_at || "0x0"),
  };
}

export const CHANNEL_READY = "ChannelReady";
