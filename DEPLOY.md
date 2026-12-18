# Hosting Tally

Tally runs as **one container**: the Fiber service node (`fnn` v0.10.1) and the web app together, behind **one
public port (8787)**. The app passes browser WebSocket connections through to `fnn`, so you need one public
address, not two. It cannot run on a serverless host such as Vercel, because `fnn` needs a long-running process
and a disk.

What the container needs:
- an environment variable `FIBER_SECRET_KEY_PASSWORD` (long random string; keep it, losing it loses the node's funds)
- a **persistent volume mounted at `/data`** (the node's keys, channels and the Tally database live there; without
  it every redeploy creates a new node and loses its channels)
- a public HTTPS URL that supports WebSockets, pointing at port 8787

## Option A: a Docker host (Railway, Render, Fly, a VPS)

1. Create a project from this GitHub repo. The root `Dockerfile` is detected automatically.
2. Add a volume mounted at `/data`.
3. Set variables: `FIBER_SECRET_KEY_PASSWORD`, `ADMIN_TOKEN`, `TEAM_REPOS=Precido2/TALLY`, and `GITHUB_TOKEN`,
   `GITHUB_WEBHOOK_SECRET` when you do the GitHub part.
4. Expose port 8787 and generate a public domain. The domain is detected automatically on Railway, Render and Fly.
   On any other host set `PUBLIC_WS_HOST=<your domain without https://>`.
5. Watch the deploy log: the first start prints the service node's testnet address and asks the faucet for 10,000 CKB.
   If the claim failed, claim 10,000 CKB for that address by hand. Each contributor channel takes 500 CKB.

## Option B: your own computer plus a free tunnel (no domain needed)

```bash
cp .env.docker.example .env        # set FIBER_SECRET_KEY_PASSWORD and ADMIN_TOKEN
docker compose up -d --build
docker compose logs -f tally       # shows the node address and the faucet claim
```

Local use: http://localhost:8787/team and http://localhost:8787/contributor.

For a public URL: `docker compose --profile tunnel up -d`, then `docker compose logs tunnel` and find the
`https://something.trycloudflare.com` address. Put that hostname (no `https://`) in `.env` as `PUBLIC_WS_HOST`
and run `docker compose up -d` again. The address changes every time the tunnel restarts, so this is for a
demo recording or a short session, not for the submission link.

## Check it

- `/team`: the channel panel shows real node data, not the "Is fnn running?" error.
- `/contributor`: enter a GitHub login and click "Start my node".
- Open the contributor channel before the demo (about 2 minutes to `ChannelReady`), never live.

The `fnn` RPC (8247) has no authentication. It listens on `127.0.0.1` inside the container and is never exposed.

## Status

Tested: the first-start script and the generated `config.yml` against the real `fnn` v0.10.1 binary (it accepts
the config and key), and the WebSocket pass-through against a stand-in WebSocket server. **Not tested:** the
Docker build, a real host, or a browser node connecting through the pass-through to a live `fnn`.
