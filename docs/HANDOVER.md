# Handover: Pragati Cloud to Amrish (with Codex)

As of 26 November 2026. Krish built Pragati Cloud with Claude; Amrish takes it forward with Codex and ChatGPT. The rules for every code change are in [AGENTS.md](../AGENTS.md).

## Summary

Pragati Cloud is built (Phase 1 foundation and Phase 2 modules 1 to 8), tested (106 automated tests) and running as a pilot on Azure with three made-up demo communities. It is ready to be taken forward, but not yet for real residents: nine go-live tasks remain (below), mostly registrations, legal paperwork and checks rather than code.

JAOA Pragati, the system Jains Ansruta Owners Association uses today, is a separate repository and deployment. Nothing here changes it.

## Links

| What | Where |
| --- | --- |
| Code | https://github.com/askkrish/pragati-cloud (main branch; currently public) |
| Rules for Codex | [AGENTS.md](../AGENTS.md) |
| Features, module by module | [README.md](../README.md) |
| Demo scripts | [docs/DEMO.md](DEMO.md) |
| Architecture | [docs/architecture.md](architecture.md) |
| Security and India's data protection law | [docs/security-and-dpdp.md](security-and-dpdp.md) |
| Adding a community | [docs/onboarding-a-community.md](onboarding-a-community.md) |
| What came from JAOA | [docs/learnings-from-jaoa.md](learnings-from-jaoa.md) |
| Azure notes | [infra/azure/README.md](../infra/azure/README.md) |
| Deploys | https://github.com/askkrish/pragati-cloud/actions/workflows/deploy-pilot.yml |
| Live pilot | https://ca-pragati-pilot-web.gentlehill-90531a97.southindia.azurecontainerapps.io (Riverside Commons demo campus; the sign-in page switches demos) |
| Azure | Resource group `rg-pragati-pilot` (South India); Terraform state in `rg-pragati-tfstate` |
| JAOA Pragati (reference only, private) | https://github.com/askkrish/jaoa-pragati |

## Access

Grant by role; never share passwords or keys in chat, code or documents.

| Access | How | For |
| --- | --- | --- |
| GitHub | Repository Settings, Collaborators: Amrish with Maintain (Admin to manage secrets) | Code, pull requests, deploys |
| Codex | Amrish connects GitHub in ChatGPT and allows Codex on this repository | Codex tasks and pull requests |
| Ask Pragathi and document reading | Create a key at console.anthropic.com; add it as the repository secret `ANTHROPIC_API_KEY`; the next deploy switches it on | The assistant and reading |
| Azure, read | Invite Amrish as a guest in Entra ID; Reader on `rg-pragati-pilot`; Cost Management Reader on the subscription | Logs, health, costs |
| Azure, change | Contributor on `rg-pragati-pilot` only when needed; normal changes go through Terraform | Emergencies, restore drill |
| SMS (later) | MSG91 and DLT registration; key into Azure as a secret | Real sign-ins |

Deploys need no personal Azure sign-in: GitHub Actions uses the deployment identity `pragati-cloud-github-deploy`, whose federated credential trusts exactly `askkrish/pragati-cloud`, environment `pilot`. If the repository is moved or renamed, update that credential in Entra ID and the `ARM_*` values in `.github/workflows/deploy-pilot.yml` in the same change, or deploys stop.

### Demo sign-ins (invented people; the code shows on screen)

The pilot's address opens the Riverside Commons campus (run by Demo Facility Services). Its sign-in page lists a person for each role to sign in as with one tap; the same page switches to the other demo communities or the operator's portfolio. Shift workers (guards, housekeeping, technicians, supervisors) have a day and a night person; only the one on shift is listed.

| Mobile | Person | Role on the campus |
| --- | --- | --- |
| +91 90000 50001 | Deepa Raghavan | Site manager (Site today) |
| +91 90000 50002 | Nisha Fernandes | Helpdesk (Inbox) |
| +91 90000 50003 / 50004 | Karthik Selvaraj / Joseph Dass | Supervisor, day / night |
| +91 90000 50005 / 50006 | Arun Kumar / Bala Subramani | Technician, day / night |
| +91 90000 50011 / 50012 | Murugan Sekar / Selvam Rajan | Security guard, day / night |
| +91 90000 50021 / 50022 | Meena Kannan / Valli Perumal | Housekeeping, day / night (Tamil) |
| +91 90000 50201 | Vasudevan Iyer | Association president (Decisions) |
| +91 90000 50203 | Imran Sheikh | Secretary, office bearer: areas and the list |
| +91 90000 50204 | Saroja Venkat | Committee coordinator: ranks the site manager's list |
| +91 90000 50202 | Geetha Srinivasan | Treasurer (Money) |
| +91 90000 50301 | Lakshmi Narayanan | Owner of A-702 (My home) |
| +91 90000 50401 | Kavitha Iyer | Office admin, Brightline Analytics (My premises) |
| +91 90000 50100 | Priya Venkatesh | Portfolio head at Demo Facility Services |

Palm Meadows (the older sample, association-run):

| Mobile | Person | Role |
| --- | --- | --- |
| +91 90000 30001 | Vasanthi Murthy | Secretary: administrator and office bearer |
| +91 90000 30003 | Rajesh Sharma | Treasurer |
| +91 90000 30002 | Sridhar Natarajan | Office bearer |
| +91 90000 30101 | Prakash Menon | Facility manager |
| +91 90000 30105 | Ravi Shankar | Staff |
| +91 93000 00483 | Deepak Sharma | Owner |

Demo data is refreshed every hour by the job `caj-pragati-pilot-demo`: new checks, and on the campus new job history, fresh open jobs, gate entries, check-ins, checkpoint scans and shift handovers.

The committee's list (Phase 5): sign in as Vasudevan or Imran and open List: list 1 with a safety item on top, two changes with reasons, a week of daily updates from Deepa, and Areas and their owners. Saroja is the coordinator who ranks it. The seed rolls the list on when its review date passes and fills in missing daily updates, so the demo stays current.

Scorecards and the two demos (Phase 4): the 15-minute scripts for the operator and for the association, and a route for both together, are in [DEMO.md](DEMO.md). Priya's portfolio shows each site's last month and this month, the service credits earned and what needs attention; each site opens to its scorecard and the client's monthly report. On the campus, Vasudevan (More, Scorecard) sees the same scorecard and report, and Report packs has the AGM pack with a draft agenda and resolutions. The campus keeps at least 60 days of history from the first of a month.

A month of money to show (Phase 3): sign in as Geetha, the treasurer. Money opens with "Closing November": bills raised, collected, bills paid and the bank matched are done, so close November. December's CAM bills for the office block and the arcade share November's actual costs, with GST; Kavitha (O-301) sees them as bills addressed to Brightline Analytics. Under Bills to pay, Demo Facility Services' December invoice is paid; at Palm Meadows (switch on the sign-in page; treasurer Rajesh Sharma) the same operator's invoice waits to be accepted or disputed. At the operator's address, Priya raises Maple Court's invoice and sees the service credit worked out. Buying has a purchase at each step. Under Bookings, Lakshmi books the party hall; Nisha (helpdesk) confirms Farida's waiting request on the bookings desk.

A day on the campus to show (Phase 2): sign in as Murugan, the day guard, and check in with a selfie; two deliveries are waiting at the gate for A-702 and O-301. Sign in as Lakshmi (A-702) or Kavitha (O-301) to let them in from the app, or invite a guest with a 6-digit pass; back as Murugan, let the visitor in and scan a checkpoint (the labels are under More, Patrol checkpoints, as Karthik). Murugan takes over last night's handover; Karthik, the day supervisor, sees attendance, patrol progress and the handovers to sign off on My team today, and changes the roster. Murugan is left unchecked-in each day so the check-in can be shown, which also makes him "not checked in" (and then late) on the supervisor's screen.

## Architecture

```
Browser ──HTTPS──▶ Web app (Container App ca-pragati-pilot-web, Node 22, Fastify + React, managed identity)
                      ├──▶ PostgreSQL 16 Flexible Server (private network, row-level security per community)
                      ├──▶ Blob Storage (files; identity only, no keys)
                      └──▶ Anthropic API (Ask Pragathi and reading; off until the key is set)

GitHub main ──▶ GitHub Actions deploy-pilot.yml:
                tests → Terraform apply → image to registry → migrations job → switch app → demo data job → 49 live checks
```

The pilot uses Azure free allowances. Before a community stores real data, move it to the production module `infra/azure/modules/pragati` (Front Door with firewall, standby database, Key Vault, private endpoints).

## What is left before real communities

The code side of each item is done; the table in [security-and-dpdp.md](security-and-dpdp.md) says what each still needs and from whom. In short:

1. SMS sign-in: Krish registers on DLT and with MSG91 ([sms-sign-in.md](sms-sign-in.md)); the key goes into Key Vault.
2. Own web address: buy the domain, add two DNS records per address ([custom-domain.md](custom-domain.md)).
3. Data processing agreement ([data-processing-agreement.md](data-processing-agreement.md)) and the residents' privacy notice: lawyer.
4. Tamil: a native speaker reads the screens ([tamil-review.md](tamil-review.md)).
5. Penetration test by an outside firm on a staging copy ([pentest-scope.md](pentest-scope.md)).
6. Restore drill: read the first run in GitHub Actions and note it in [restore-drill.md](restore-drill.md).
7. Breach runbook, notices and Azure Monitor alerts.
8. Production installation (`modules/pragati`) when the first client signs, with the Azure owner present.
9. Decide whether the repository stays public or moves to a company organisation.

Start 1 and 3 first; they wait on others.

## Working with Codex

1. Create a Codex cloud environment for this repository. Ask for Node 22 and PostgreSQL 16, then `npm ci`, `npm run build`, `npm test`. Publish it only when all tests pass. Agent internet: package managers only. No secrets needed.
2. First prompt (no changes): "Read AGENTS.md and docs/HANDOVER.md, run npm test, then explain how a request travels from the browser to the database and how communities are kept apart. List anything in the docs that no longer matches the code. Change nothing."
3. First safe task: "Write scripts/export-labels.ts that prints every English phrase and its Tamil draft from web/src/i18n.ts into a CSV a Tamil reviewer can correct, with a column for phrases that have no Tamil yet. Add a test. Open a pull request."
4. Before every merge: "Review this pull request against the ten rules in AGENTS.md; for each, pass or fail with the line that shows it. Run npm test and npm run typecheck."
5. Bigger changes (MSG91 sign-in, production move): plan first, then small pull requests with tests.

Read every diff touching `db/migrations/`, `server/src/db.ts`, `services/ledger.ts`, `services/approvals.ts` or `test/isolation.test.ts` yourself.

## Costs

The pilot is designed to cost well under ₹500 a month during Azure's 12-month free allowances (database B1ms and registry), which end about November 2027. A ₹3,000 budget alert is on the subscription. The Anthropic key is pay per use, model `claude-haiku-5-5`, capped by the app at 25 questions a person a day, 1,500 a community a month and 40 document reads a person a day; every question's cost is logged.

## First week

- [ ] Access: GitHub, Azure Reader, Anthropic key as a secret.
- [ ] Read this file, AGENTS.md, README.md, docs/architecture.md.
- [ ] Walk the pilot as each demo person: a check, a request, quotations, an approval, a voucher paid.
- [ ] Run locally with `npm test` green.
- [ ] Set up Codex; run the first two prompts; merge the first pull request and watch the deploy pass 27 of 27 live checks.
- [ ] Start DLT registration, the lawyer and the Tamil reviewer.
- [ ] Agree with Krish on the domain and the repository's visibility.
