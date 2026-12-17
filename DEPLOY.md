# Hosting Tally (Docker)

Runs the service node (`fnn` v0.10.1), the Tally app and, optionally, a Cloudflare tunnel on one machine
(a small VPS or any computer that stays on). It cannot run on a serverless host such as Vercel: `fnn`
needs a long-running process and a disk.

## 1. Configure

```bash
cp .env.docker.example .env
```

Fill in `.env`: `FIBER_SECRET_KEY_PASSWORD` (long random string, keep it), `ADMIN_TOKEN`, and the GitHub
values if you use them. Leave `PUBLIC_WS_HOST` and `TUNNEL_TOKEN` empty for a local run.

## 2. Start

```bash
docker compose up -d --build
docker compose logs -f fnn      # first start prints the service node's testnet address and claims faucet CKB
```

On first start the `fnn` container creates its CKB key, asks the Nervos faucet for 10,000 test CKB, and
writes `config.yml`. If the faucet claim failed, claim 10,000 CKB for the address by hand
(`docker compose exec fnn cat /data/address.txt`). Each contributor channel takes 500 CKB.

Check it: `docker compose exec fnn curl -s localhost:8247 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"node_info","params":[]}'`
and open http://localhost:8787/team (the channel panel should no longer show an error).

## 3. Make it public (Cloudflare tunnel)

1. Cloudflare Zero Trust -> Networks -> Tunnels -> create a tunnel, copy its token into `TUNNEL_TOKEN`.
2. Add two public hostnames to that tunnel:
   - `tally.example.com` -> `http://tally:8787` (the app)
   - `ws.example.com` -> `http://fnn:8249` (the Fiber WebSocket listener browsers connect to)
3. Set `PUBLIC_WS_HOST=ws.example.com` in `.env`. The app then hands browsers
   `/dns4/ws.example.com/tcp/443/wss/p2p/<peer id>`; the peer id is derived for you.
4. `docker compose --profile tunnel up -d --build`
5. GitHub webhook payload URL: `https://tally.example.com/webhooks/github`.

Only the app and the WebSocket port are exposed. The `fnn` RPC (8247) has no authentication and is never
published to the host. Do not publish it, and do not point a hosted app at a node RPC over the internet.

## 4. Before the demo

Open the contributor channel in advance (about 2 minutes to reach `ChannelReady`), never live. Back up the
`fnn-data` volume and keep `FIBER_SECRET_KEY_PASSWORD`: without them the node's funds are lost.

## Status

The init script and generated config were tested against the real `fnn` v0.10.1 binary (it accepts the
config and key). The Docker builds, the compose stack and the tunnel have **not** been run end to end.
