# Tally: market research and size

Tally lets a dev team fund one Fiber channel and pay contributors within seconds of each merged pull request that passes public, fixed rules.

![From finished work to paid](docs/market/today-vs-tally.svg)

## 1. Research conducted

**Desk research (sourced)**

- GitHub Octoverse 2025: more than 180 million developers, and about 43.2 million pull requests merged per month in 2025, up from 35 million in 2024. The same report says review time is growing faster than the number of maintainers, which is the gap rule-based acceptance addresses.
- Upwork Future Workforce Index: skilled freelancers are 38% of US knowledge workers in 2026, up from 28% a year earlier, and skilled freelancers earned $1.5 trillion in 2024.

**Product comparison.** We compared invoicing, bounty platforms (Algora, IssueHunt), escrow marketplaces and manual transfers (section 4).

**User conversations.** _To be added by the team: who was asked, how many, and what they said._

## 2. Market signals

More merged work every year means more work that someone has to review and pay for.

![Merged pull requests per month on GitHub](docs/market/pr-growth.svg)

The people Tally pays are a growing share of the skilled workforce.

![Share of US skilled knowledge workers who freelance](docs/market/freelance-share.svg)

Other signals from the same sources:

- 180 million+ developers on GitHub, with 36 million+ joining in one year (+23%).
- Maintainer review capacity is not keeping pace with the number of contributors and the volume of pull requests, so teams need acceptance they can trust without reading every line.
- Skilled freelancing is growing fast, and more of it is remote and project-based, so more payments are small and frequent.

## 3. Market size (counted in merged PRs, Tally's unit of payment)

![TAM, SAM and SOM](docs/market/tam-sam-som.svg)

| Level | Definition | Estimate | Basis |
| --- | --- | --- | --- |
| TAM | All merged PRs on GitHub | about 43 million per month | Sourced (Octoverse 2025) |
| SAM | Paid, per-task work by small teams: agencies, startups, funded open source | about 20,000 to 43,000 PRs per month | Assumption: 0.05% to 0.1% of TAM |
| SOM | First reachable segment | about 600 PRs per month | Assumption: 20 pilot teams x 30 paid PRs each |

To convert to money: monthly value = PRs per month x average payout. We have no measured average payout yet, so we do not state a dollar figure.

**Assumptions**

- The SAM percentage is an assumption, not a measured figure. Validating it with real teams is our first research task.
- Early adopters already pay contributors and already use GitHub labels, reviews and CI.
- Revenue (planned): a small percentage of volume or a flat monthly fee per team. No pricing evidence yet.
- Tally runs on Fiber testnet with test CKB, so these numbers describe demand, not current revenue.
- One instance serves one team today, which is why the SOM is a small number of pilot teams.

## 4. Competitive landscape

| Option | Pays | Who decides "done" | Public record | Fit for many small payments |
| --- | --- | --- | --- | --- |
| Invoice and pay run | After an invoice cycle | A person, case by case | No | Poor: one invoice per payment |
| Bounty platforms (Algora, IssueHunt) | A lump sum per bounty | Maintainer or platform | Platform-specific | One bounty at a time |
| Escrow marketplaces | After approval releases escrow | A person signs off | Platform-specific | Fees and sign-off on each job |
| Manual transfer after merge | When the maintainer remembers | The maintainer | No | Does not scale |
| **Tally** | Seconds after the merge | Fixed rules that both sides can read | Yes, a hash-chained log anyone can verify | Built for it: one funded channel, many small payments |

## 5. Go-to-market plan

```mermaid
flowchart LR
  A["Pilot on our own repo<br/>full merge-to-payout run"] --> B["5 friendly teams<br/>agencies and open source"]
  B --> C["20 pilot teams<br/>about 600 paid PRs per month"]
  C --> D["Multi-team hosting<br/>GitHub sign-in for contributors"]
  D --> E["Mainnet and stablecoins"]
```

## 6. Risks and what we will validate

- **Willingness to pay per merged PR.** Ask pilot teams what they pay today and how long it takes.
- **Contributor identity.** The GitHub login is self-declared today, so binding it to GitHub sign-in is required before public use.
- **Gaming.** Rules require a second reviewer, green CI on the merge commit, a pre-set label and caps. We will watch for abuse in the pilot.
- **Testnet only.** Real-money use needs mainnet and, ideally, stablecoin payouts.

## 7. Sources

- GitHub Octoverse 2025: https://github.blog/news-insights/octoverse/octoverse-a-new-developer-joins-github-every-second-as-ai-leads-typescript-to-1/
- Open source outlook (review capacity vs contributors): https://github.blog/open-source/what-to-expect-for-open-source-in-2026/
- Upwork Future Workforce Index 2026: https://investors.upwork.com/node/13166/pdf
- Upwork Future Workforce Index 2025 ($1.5 trillion earnings): https://www.upwork.com/press/releases/upwork-study-finds-1-in-4-u-s-skilled-knowledge-workers-now-work-independently-generating-1-5-trillion-in-earnings
