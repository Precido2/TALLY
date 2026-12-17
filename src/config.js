// Team configuration: defaults and validation.
// One team per Tally instance keeps the scope small. Everything is stored in SQLite
// and editable from the team page (admin token required).

export const DEFAULT_CONFIG = {
  teamName: "Tally demo team",
  repos: ["Precido2/TALLY"], // allowlisted GitHub repos, "owner/name"
  defaultBranch: "main",
  reviewers: ["Precido2"], // team members: they can review, and they can set size labels
  priceCard: { XS: 1, S: 2, M: 5, L: 10 }, // CKB per merged PR, by size label
  minChangedLines: 10,
  dailyCapPerContributor: 50, // CKB per contributor per UTC day
  totalCapPerChannel: 400, // CKB across the whole channel
  vetoWindowMinutes: 0, // 0 = instant payout; >0 = admin can veto during the window
  channelFundingCkb: 500, // CKB the service node puts into each contributor channel
};

const isPositive = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;
const isNonNegative = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

// Returns { ok, errors, config }. Unknown fields are dropped.
export function validateConfig(input) {
  const errors = [];
  const c = input && typeof input === "object" ? input : {};

  const teamName = typeof c.teamName === "string" && c.teamName.trim() ? c.teamName.trim().slice(0, 80) : DEFAULT_CONFIG.teamName;

  const repos = Array.isArray(c.repos) ? [...new Set(c.repos.map((r) => String(r).trim()).filter(Boolean))] : [];
  if (repos.length === 0) errors.push("At least one allowlisted repo (owner/name) is required.");
  if (repos.some((r) => !/^[\w.-]+\/[\w.-]+$/.test(r))) errors.push("Repos must look like owner/name.");

  const defaultBranch = typeof c.defaultBranch === "string" ? c.defaultBranch.trim() : "";
  if (!defaultBranch) errors.push("Default branch is required.");

  const reviewers = Array.isArray(c.reviewers) ? [...new Set(c.reviewers.map((r) => String(r).trim().replace(/^@/, "")).filter(Boolean))] : [];
  if (reviewers.length === 0) errors.push("At least one team reviewer is required.");
  if (reviewers.some((r) => !/^[A-Za-z0-9-]+$/.test(r))) errors.push("Reviewer names must be GitHub logins.");

  const priceCard = {};
  for (const size of ["XS", "S", "M", "L"]) {
    const v = Number(c.priceCard?.[size]);
    if (!isPositive(v)) errors.push(`Price for ${size} must be a positive number of CKB.`);
    priceCard[size] = v;
  }

  const minChangedLines = Number(c.minChangedLines);
  if (!Number.isInteger(minChangedLines) || minChangedLines < 0) errors.push("Minimum changed lines must be a whole number of 0 or more.");

  const dailyCapPerContributor = Number(c.dailyCapPerContributor);
  if (!isPositive(dailyCapPerContributor)) errors.push("Daily cap must be a positive number of CKB.");

  const totalCapPerChannel = Number(c.totalCapPerChannel);
  if (!isPositive(totalCapPerChannel)) errors.push("Total cap must be a positive number of CKB.");

  const vetoWindowMinutes = Number(c.vetoWindowMinutes);
  if (!Number.isInteger(vetoWindowMinutes) || vetoWindowMinutes < 0) errors.push("Veto window must be a whole number of minutes (0 = instant).");

  const channelFundingCkb = Number(c.channelFundingCkb);
  if (!Number.isFinite(channelFundingCkb) || channelFundingCkb < 500) errors.push("Channel funding must be at least 500 CKB (the Fiber node rejects smaller channels).");

  if (errors.length > 0) return { ok: false, errors, config: null };
  return {
    ok: true,
    errors: [],
    config: { teamName, repos, defaultBranch, reviewers, priceCard, minChangedLines, dailyCapPerContributor, totalCapPerChannel, vetoWindowMinutes, channelFundingCkb },
  };
}
