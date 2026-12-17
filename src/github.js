// GitHub access: webhook signature check and a small read-only REST client.
// Every fact the rules engine uses comes from these live API calls; nothing is mocked.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhookSignature(secret, rawBody, signatureHeader) {
  if (!secret || !signatureHeader) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signatureHeader));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Issue numbers a PR says it closes: "Closes #12", "Fixes owner/repo#12", "Resolves #12".
export function closingIssueNumbers(body) {
  const out = new Set();
  const re = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
  let m;
  while ((m = re.exec(body || ""))) out.add(Number(m[1]));
  return [...out];
}

export class GitHub {
  constructor({ token, apiBase = "https://api.github.com" }) {
    this.token = token;
    this.apiBase = apiBase.replace(/\/$/, "");
  }

  headers(accept) {
    const h = {
      Accept: accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "tally",
    };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  async request(path, { accept, raw = false } = {}) {
    const res = await fetch(this.apiBase + path, { headers: this.headers(accept), signal: AbortSignal.timeout(20000) });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`GitHub ${path}: HTTP ${res.status} ${text.slice(0, 160)}`);
    }
    if (raw) return { text: await res.text(), link: res.headers.get("link") };
    return { data: await res.json(), link: res.headers.get("link") };
  }

  async paginate(path) {
    let url = path;
    const items = [];
    for (let page = 0; page < 10 && url; page++) {
      const { data, link } = await this.request(url);
      if (Array.isArray(data)) items.push(...data);
      const next = /<([^>]+)>;\s*rel="next"/.exec(link || "");
      url = next ? next[1].replace(this.apiBase, "") : null;
    }
    return items;
  }

  async getPull(repo, number) {
    const { data: p } = await this.request(`/repos/${repo}/pulls/${number}`);
    return {
      repo,
      number: p.number,
      author: p.user?.login || null,
      title: p.title,
      url: p.html_url,
      merged: Boolean(p.merged),
      mergedAt: p.merged_at,
      mergeCommitSha: p.merge_commit_sha,
      baseRef: p.base?.ref,
      createdAt: p.created_at,
      changedLines: (p.additions || 0) + (p.deletions || 0),
      labels: (p.labels || []).map((l) => l.name),
      body: p.body || "",
    };
  }

  async getReviews(repo, number) {
    const reviews = await this.paginate(`/repos/${repo}/pulls/${number}/reviews?per_page=100`);
    return reviews.map((r) => ({ login: r.user?.login || null, state: r.state, submittedAt: r.submitted_at }));
  }

  async getCi(repo, sha) {
    const [{ data: checks }, { data: status }] = await Promise.all([
      this.request(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`),
      this.request(`/repos/${repo}/commits/${sha}/status`),
    ]);
    return {
      checkRuns: (checks.check_runs || []).map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion })),
      status: { state: status.state, totalCount: status.total_count || 0 },
    };
  }

  // SHA-256 of the unified diff of the PR (used to spot duplicate PRs).
  async getDiffHash(repo, number) {
    const { text } = await this.request(`/repos/${repo}/pulls/${number}`, { accept: "application/vnd.github.diff", raw: true });
    return createHash("sha256").update(text).digest("hex");
  }

  // "labeled" events for a PR or an issue, newest last.
  async getLabelEvents(repo, number, source) {
    const events = await this.paginate(`/repos/${repo}/issues/${number}/timeline?per_page=100`);
    return events
      .filter((e) => e.event === "labeled" && e.label)
      .map((e) => ({ label: e.label.name, addedAt: e.created_at, addedBy: e.actor?.login || null, source }));
  }

  async getIssue(repo, number) {
    const { data: i } = await this.request(`/repos/${repo}/issues/${number}`);
    return { number: i.number, title: i.title, state: i.state, labels: (i.labels || []).map((l) => l.name), url: i.html_url, createdAt: i.created_at };
  }

  // Recently updated closed PRs, for the polling fallback when a webhook was missed.
  async listRecentlyClosedPulls(repo, limit = 10) {
    const { data } = await this.request(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${limit}`);
    return data.map((p) => ({ number: p.number, merged: Boolean(p.merged_at), mergedAt: p.merged_at, author: p.user?.login || null, title: p.title, url: p.html_url }));
  }
}
