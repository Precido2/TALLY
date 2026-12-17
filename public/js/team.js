// Team dashboard: live node counters, rule configuration, payouts, evaluated PRs.
import { api, esc, ckb, fmtTime, timeAgo, shortHash, highlightNav, adminToken, setAdminToken } from "/js/common.js";

highlightNav();
const $ = (id) => document.getElementById(id);
let team = null;
let verified = false; // whether the current admin token was accepted

function badge(text, kind) {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

const PAYOUT_KIND = { paid: "ok", paying: "warn", due: "warn", queued_veto: "warn", awaiting_contributor: "warn", failed: "bad", vetoed: "bad" };
const PR_KIND = { paid: "ok", approved: "warn", awaiting_contributor: "warn", payout_failed: "bad", rejected: "bad", vetoed: "bad" };

function fillForm(c) {
  $("f-teamName").value = c.teamName;
  $("f-defaultBranch").value = c.defaultBranch;
  $("f-repos").value = c.repos.join(", ");
  $("f-reviewers").value = c.reviewers.join(", ");
  for (const s of ["XS", "S", "M", "L"]) $("f-price-" + s).value = c.priceCard[s];
  $("f-minChangedLines").value = c.minChangedLines;
  $("f-dailyCapPerContributor").value = c.dailyCapPerContributor;
  $("f-totalCapPerChannel").value = c.totalCapPerChannel;
  $("f-vetoWindowMinutes").value = c.vetoWindowMinutes;
  $("f-channelFundingCkb").value = c.channelFundingCkb;
}

function readForm() {
  const num = (id) => Number($(id).value);
  const list = (id) => $(id).value.split(",").map((s) => s.trim()).filter(Boolean);
  return {
    teamName: $("f-teamName").value.trim(),
    defaultBranch: $("f-defaultBranch").value.trim(),
    repos: list("f-repos"),
    reviewers: list("f-reviewers"),
    priceCard: { XS: num("f-price-XS"), S: num("f-price-S"), M: num("f-price-M"), L: num("f-price-L") },
    minChangedLines: num("f-minChangedLines"),
    dailyCapPerContributor: num("f-dailyCapPerContributor"),
    totalCapPerChannel: num("f-totalCapPerChannel"),
    vetoWindowMinutes: num("f-vetoWindowMinutes"),
    channelFundingCkb: num("f-channelFundingCkb"),
  };
}

function renderAdmin() {
  const can = team.adminEnabled;
  const on = can && verified;
  $("admin-badge").textContent = !can ? "admin disabled on server" : on ? "admin active" : "admin off";
  $("admin-badge").className = `badge ${on ? "ok" : "neutral"}`;
  $("admin-card").hidden = false;
  $("admin-input").disabled = !can;
  $("save-btn").disabled = !on;
  $("sweep-btn").hidden = !on;
  $("config-msg").textContent = !can ? "Set ADMIN_TOKEN on the server to edit rules." : on ? "" : "Enter the admin token to edit rules, veto or retry payouts.";
  for (const el of $("config-form").querySelectorAll("input")) el.disabled = !on;
}

function renderAlerts() {
  const a = [];
  if (!team.adminEnabled) a.push(`<div class="note warn"><strong>Admin actions are disabled.</strong> The server was started without <code>ADMIN_TOKEN</code>, so the rules can be viewed but not changed and payouts cannot be vetoed or retried.</div>`);
  if (!team.githubConfigured) a.push(`<div class="note info"><strong>GITHUB_TOKEN is not set.</strong> Tally reads GitHub without a token (60 requests an hour), so the 20-second polling is off. Use “Check GitHub now” after merging a PR.</div>`);
  if (!team.webhookConfigured) a.push(`<div class="note info"><strong>GITHUB_WEBHOOK_SECRET is not set.</strong> The webhook endpoint is closed. ${team.githubConfigured ? "Tally still polls the allowlisted repos every 20 seconds for merged PRs." : "With no GitHub token either, polling is off: use “Check GitHub now” after merging a PR."}</div>`);
  if (!team.node.ok) a.push(`<div class="note bad"><strong>The Fiber service node is not reachable.</strong> ${esc(team.node.error || "")} Start <code>fnn</code> and make sure <code>FIBER_RPC_URL</code> points at its RPC port.</div>`);
  if (team.sweep.error) a.push(`<div class="note bad"><strong>Last GitHub check failed.</strong> ${esc(team.sweep.error)}</div>`);
  $("alerts").innerHTML = a.join("");
}

function renderNode() {
  const n = team.node;
  if (!n.ok) {
    $("node-body").innerHTML = `<div class="empty">No data from the service node.</div>`;
    $("node-meta").textContent = "";
    return;
  }
  const c = n.counters;
  $("node-meta").textContent = `node ${n.info.node_name || "(unnamed)"} · fnn ${n.info.version} · ${shortHash(n.info.pubkey, 8)}`;
  const tiles = [
    ["Channels open", c.channelsOpen, `of ${n.channels.length} channel${n.channels.length === 1 ? "" : "s"} ever`],
    ["Channel balance", `${ckb(c.localBalance / 1e8)} CKB`, `spendable by the service node · ${ckb(c.remoteBalance / 1e8)} CKB on the contributors' side`],
    ["Payments sent", c.paymentsSent, `${ckb(c.paidTotal / 1e8)} CKB paid out in total`],
    ["On-chain transactions", c.onchainTxs, "funding and closing txs used by the channels"],
    ["Peers", n.info.peers_count, "connected Fiber peers"],
  ];
  const rows = n.channels.length
    ? n.channels
        .map(
          (ch) => `<tr>
          <td>${badge(ch.state, ch.state === "ChannelReady" ? "ok" : ["Closed", "Abandoned"].includes(ch.state) ? "bad" : "warn")}</td>
          <td class="mono tiny">${esc(shortHash(ch.pubkey, 12))}</td>
          <td>${ckb(ch.local_balance / 1e8)} CKB</td>
          <td>${ckb(ch.remote_balance / 1e8)} CKB</td>
          <td class="mono tiny">${esc(ch.funding_tx_hash ? shortHash(ch.funding_tx_hash, 10) : "–")}</td>
        </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="muted">No channels yet. A channel is opened to a contributor's browser node when they start their node and have testnet CKB.</td></tr>`;
  $("node-body").innerHTML = `
    <div class="grid four">${tiles.map(([label, value, sub]) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${esc(sub)}</div></div>`).join("")}</div>
    <div class="card" style="margin-top:1rem">
      <h3 style="margin-bottom:.5rem">Channels on the service node</h3>
      <div class="table-wrap"><table><thead><tr><th>State</th><th>Peer (contributor's browser node)</th><th>Service balance</th><th>Contributor balance</th><th>Funding tx</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderPayouts() {
  const ps = team.payouts;
  $("payouts-meta").textContent = ps.length ? `${ps.length} payout${ps.length === 1 ? "" : "s"}` : "";
  if (ps.length === 0) {
    $("payouts-card").innerHTML = `<div class="empty">No payouts yet. When a merged PR passes every rule, a payout row appears here and is sent over Fiber.</div>`;
    return;
  }
  const admin = team.adminEnabled && verified;
  $("payouts-card").innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>#</th><th>Pull request</th><th>To</th><th>Amount</th><th>Status</th><th>Payment hash</th><th>Created</th><th></th></tr></thead>
    <tbody>${ps
      .map((p) => {
        let action = "";
        if (admin && p.status === "queued_veto") action = `<button class="danger small" data-veto="${p.id}">Veto</button>`;
        if (admin && p.status === "failed") action = `<button class="secondary small" data-retry="${p.id}">Retry</button>`;
        const detail = [];
        if (p.error) detail.push(esc(p.error));
        if (p.veto_until && p.status === "queued_veto") detail.push(`veto window closes ${esc(fmtTime(p.veto_until))}`);
        if (p.status === "paid" && p.duration_ms != null) detail.push(`sent in ${p.duration_ms} ms${p.fee_ckb != null ? `, fee ${ckb(p.fee_ckb)} CKB` : ""}`);
        return `<tr>
          <td class="mono">${p.id}</td>
          <td>${p.repo ? `${esc(p.repo)}#${p.pr_number}` : "–"}</td>
          <td>@${esc(p.login)}</td>
          <td>${ckb(p.amount_ckb)} CKB</td>
          <td>${badge(p.status, PAYOUT_KIND[p.status] || "neutral")}${detail.length ? `<div class="tiny muted">${detail.join(" · ")}</div>` : ""}</td>
          <td class="mono tiny">${esc(shortHash(p.payment_hash, 10))}</td>
          <td class="small" title="${esc(p.created_at)}">${esc(timeAgo(p.created_at))}</td>
          <td>${action}</td>
        </tr>`;
      })
      .join("")}</tbody></table></div>`;
  for (const b of $("payouts-card").querySelectorAll("[data-veto]")) b.onclick = () => act(`/api/payouts/${b.dataset.veto}/veto`, "Vetoed.");
  for (const b of $("payouts-card").querySelectorAll("[data-retry]")) b.onclick = () => act(`/api/payouts/${b.dataset.retry}/retry`, "Retried.");
}

function renderPrs() {
  const prs = team.prs;
  if (prs.length === 0) {
    $("prs-card").innerHTML = `<div class="empty">No pull requests evaluated yet. Open a PR that says <code>Closes #N</code> against an allowlisted repo, get it approved by a team reviewer and merge it.</div>`;
    return;
  }
  $("prs-card").innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Pull request</th><th>Author</th><th>Decision</th><th>Size</th><th>Amount</th><th>Reason / note</th><th>Updated</th></tr></thead>
    <tbody>${prs
      .map(
        (p) => `<tr>
        <td><a href="${esc(p.url || "#")}" target="_blank" rel="noopener">${esc(p.repo)}#${p.number}</a><div class="tiny muted">${esc(p.title || "")}</div></td>
        <td>@${esc(p.author || "?")}</td>
        <td>${badge(p.status, PR_KIND[p.status] || "neutral")}</td>
        <td>${esc(p.size_label || "–")}</td>
        <td>${p.amount_ckb != null ? ckb(p.amount_ckb) + " CKB" : "–"}</td>
        <td class="small">${esc(p.note || "")}</td>
        <td class="small" title="${esc(p.updated_at)}">${esc(timeAgo(p.updated_at))}</td>
      </tr>`,
      )
      .join("")}</tbody></table></div>`;
}

function renderContributors() {
  const cs = team.contributors;
  if (cs.length === 0) {
    $("contributors-card").innerHTML = `<div class="empty">No contributor has opened the contributor page yet.</div>`;
    return;
  }
  $("contributors-card").innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>GitHub login</th><th>Browser node pubkey</th><th>Testnet CKB address</th><th>Last seen</th></tr></thead>
    <tbody>${cs.map((c) => `<tr><td>@${esc(c.login)}</td><td class="mono tiny">${esc(c.pubkey)}</td><td class="mono tiny">${esc(c.address || "–")}</td><td class="small">${esc(timeAgo(c.updated_at))}</td></tr>`).join("")}</tbody></table></div>`;
}

async function load() {
  try {
    team = await api("/api/team");
    $("team-name").textContent = team.config.teamName;
    document.title = `${team.config.teamName} · Tally`;
    if (!document.activeElement || !$("config-form").contains(document.activeElement)) fillForm(team.config);
    renderAdmin();
    renderAlerts();
    renderNode();
    renderPayouts();
    renderPrs();
    renderContributors();
  } catch (err) {
    $("alerts").innerHTML = `<div class="note bad"><strong>Could not load the dashboard.</strong> ${esc(err.message)}</div>`;
  }
}

async function act(path, okMsg) {
  try {
    await api(path, { method: "POST", admin: true });
    await load();
  } catch (err) {
    $("alerts").innerHTML = `<div class="note bad">${esc(err.message)}</div>`;
  }
}

$("admin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = $("admin-input").value;
  if (!token) return;
  setAdminToken(token);
  try {
    // Prove the token by asking the server to save the unchanged config.
    await api("/api/config", { method: "PUT", admin: true, body: team.config });
    verified = true;
    $("admin-input").value = "";
  } catch (err) {
    verified = false;
    setAdminToken("");
    $("config-msg").textContent = err.message;
  }
  renderAdmin();
  await load();
});

$("admin-clear").onclick = () => {
  verified = false;
  setAdminToken("");
  renderAdmin();
  load();
};

$("sweep-btn").onclick = async () => {
  $("sweep-btn").disabled = true;
  try {
    await api("/api/sweep", { method: "POST", admin: true });
  } catch (err) {
    $("alerts").innerHTML = `<div class="note bad">${esc(err.message)}</div>`;
  }
  $("sweep-btn").disabled = false;
  load();
};

$("config-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("config-msg").textContent = "Saving…";
  try {
    const r = await api("/api/config", { method: "PUT", admin: true, body: readForm() });
    $("config-msg").textContent = r.changed ? `Saved ${r.changed} change${r.changed === 1 ? "" : "s"} and logged them.` : "No changes.";
    await load();
  } catch (err) {
    $("config-msg").textContent = err.message;
  }
});

$("refresh-btn").onclick = load;

// If a token is already in this tab, check it silently.
(async () => {
  if (adminToken() && team === null) {
    try {
      const c = await api("/api/config");
      if (c.adminEnabled) {
        await api("/api/config", { method: "PUT", admin: true, body: c.config });
        verified = true;
      }
    } catch {
      verified = false;
      setAdminToken("");
    }
  }
  await load();
})();
setInterval(() => {
  if (!document.hidden) load();
}, 5000);
