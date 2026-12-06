# AGENTS.md: how to work on Pragati Cloud

Read this first on every task. The longer handover is in `docs/HANDOVER.md`.

## What this is

Pragati Cloud runs residential, commercial and mixed-use sites for owners' associations and for facility management companies (operators) from one codebase: each role's home with SLA clocks, operations checklists, work orders, procurement, project delivery, double-entry finance, committee approvals, notices, records, report packs, an operator's portfolio, an AI assistant (Ask Pragathi) and document reading. It is the multi-community successor to JAOA Pragati, which is a separate, live system.

Status: a pilot on Azure with made-up demo data: the Riverside Commons campus run by Demo Facility Services, and three association-run communities. No real residents yet. The rebuild follows the blueprint of 4 December 2026 in phases; Phase 1 (operators, contracts, mixed use, a home per role, the new look) Phase 2 (one job path, the gate, check-in, roster, patrols, shift handovers) Phase 3 (bills by occupier type, CAM on actual costs, the operator's invoices, the month's close, Buying, bookings) Phase 4 (monthly scorecards, the portfolio by month, the client's monthly report, the AGM pack, two months of demo history, demo scripts in `docs/DEMO.md`) and Phase 5 (the committee's areas and owners, the site manager's ranked list with safety first, the review pack, the daily update; and the pre-launch work in `docs/security-and-dpdp.md`) are done.

## Commands

| Task | Command |
| --- | --- |
| Install | `npm ci` |
| Build (web, type check, server bundle) | `npm run build` |
| Type check only | `npm run typecheck` |
| Tests (168, against a fresh Postgres database the tests create) | `npm test` (set `TEST_ADMIN_URL=postgres://<admin>@localhost:5432/postgres` if needed) |
| Local database: roles, database, migrations | `npm run db:setup -- postgres://<admin>@localhost:5432/postgres pragati_dev` |
| Apply new migrations | `DATABASE_URL_OWNER=... npm run db:migrate` |
| Demo data | `node --env-file=.env --import tsx seed/samples.ts` |
| Run | `npm run build && node --env-file=.env dist/server/main.js`, then open http://riverside-commons.localhost:8080 (choose a role) or http://demo-fs.localhost:8080 (portfolio) |

The app does not read `.env` by itself; pass `--env-file=.env` or export the values. Needs Node 22 and PostgreSQL 16. `PRAGATI_DEV_SHOW_OTP=1` shows sign-in codes on screen in development. Demo people: the campus sign-in page lists one per role (90000 50001 to 50411); portfolio head 90000 50100; Palm Meadows administrator 90000 30001.

Before you finish any task: `npm run build` and `npm test` must both pass.

## Layout

```
server/src/routes/     API, one file per area; index.ts registers them
server/src/services/   approvals.ts (approval engine), ledger.ts (double-entry books), audit.ts,
                       files.ts + storage.ts (Blob or disk), ai.ts (all Claude calls),
                       internal.ts (getAs: internal lookups with the person's own permissions)
server/src/services/sla.ts   the two SLA clocks on every job, the site scorecard, what each contracted service covers
server/src/routes/now.ts     "what needs me now" for each role's home; operator.ts the portfolio; site.ts shifts and companies
server/src/routes/gate.ts    visitors, passes and the home's answer; workforce.ts check-in, roster, patrols, handovers
server/src/services/roster.ts  who is on shift now, with leave and swapped shifts
server/src/services/scorecard.ts  a site's card for a month (or any run of days), its measures, trend and shortfalls;
                       reports.ts the client's monthly report and the AGM draft; routes/scorecard.ts serves both sides
server/src/services/plan.ts  areas (app.area_for), the list (start, change, safety first), the daily update draft;
                       routes/plan.ts serves areas, the list, the review pack and daily updates
server/src/routes/integrations.ts  Settings, Integrations: the community's Claude key, WhatsApp and SMS, which events
                       send a message, a test message and the log; services/messaging.ts the outbox and senders,
                       services/secrets.ts the encryption of the keys; routes/voice.ts ratings of requests and polls
server/src/routes/invoices.ts  the operator's monthly invoice (operator side and site side); money.ts the month's close;
                       bookings.ts facility bookings; buying.ts every purchase by step
server/src/db.ts       one transaction per request, scoped to one site (withTenant) or one operator (withOperator), never both
server/src/actor.ts    who is asking, what they may do, their home; roles lapse with the contract and outside the shift
web/src/pages/         React screens, one per area; Homes.tsx (each role's home), Portfolio.tsx (operator's office),
                       Gate.tsx (gate, visitors, patrols, checkpoints), Workforce.tsx (check-in, handover, roster),
                       Close.tsx (the month's close, bills to pay, bills), Bookings.tsx, Buying.tsx,
                       Scorecard.tsx (scorecard and monthly report, site and operator),
                       Plan.tsx (the list, areas, the daily update, the review pack),
                       Integrations.tsx (Settings, Integrations), Polls.tsx (polls on the notice board and the home)
web/src/theme.ts       each person's background (white, sky, sand, mint, dark) and text size, on their own device
web/src/i18n.ts        English and Tamil strings; i18n-ta.ts the newer screens' Tamil (a draft awaiting native review; docs/tamil-review.md)
db/migrations/         numbered SQL files, append-only
seed/                  made-up demo communities; campus.ts builds Riverside Commons and refreshes its open jobs;
                       campus-day.ts tops up its gate, check-ins, checkpoint scans and handovers;
                       campus-money.ts its month of bills, CAM, the operator's invoices, purchases and bookings
                       history.ts how far back the campus history goes (60 days from the first of a month);
                       plan.ts the areas' owners, the list and a week of daily updates, kept current;
                       voice.ts residents' ratings of finished requests and the demo polls
test/                  node:test suites; isolation.test.ts guards community separation
scripts/               platform.ts (create/suspend communities), smoke.ts (live checks), db-setup.ts,
                       restore-check.ts (the restore drill's checks)
infra/azure/           Terraform: modules/pragati-pilot (running), modules/pragati (production, not applied)
.github/workflows/     ci.yml (every push and PR), deploy-pilot.yml (push to main deploys),
                       restore-drill.yml (monthly: restore to a temporary server, check, delete)
```

No ORM: SQL is written by hand. Inputs are checked with zod. Errors are thrown with `fail(status, message, code)`; the error's status property is `.status`.

## Rules that must not be broken

1. **Leave JAOA Pragati alone.** Never push to `askkrish/jaoa-pragati`, redeploy it, or connect to its database.
2. **Made-up data only.** Tests, seeds and screenshots use invented people and numbers. Never add real residents, bank details or JAOA records.
3. **Every community table is fenced.** New tables holding community data get `tenant_id`, `enable` and `force row level security`, the `tenant_isolation` policy using `app.current_tenant()`, and foreign keys that include `tenant_id`, for example `(tenant_id, node_id) references app.property_nodes (tenant_id, id)`. Tables holding an operator's own data get `operator_id` and a policy using `app.current_operator()` instead. Never set both settings in one transaction. Never weaken `test/isolation.test.ts` or `test/operators.test.ts`.
4. **The app's database role stays narrow.** The app connects as `pragati_web` (member of `pragati_app`). Never grant it ownership, `bypassrls`, delete on the audit trail, or access to sign-in tables. Never run the app as `pragati_owner`.
5. **Migrations only move forward.** Never edit a migration already in `db/migrations/` (0001 to 0017 are deployed). Add the next number. New permission keys go into the permissions catalog and `platform.role_templates()` in the same migration.
6. **Money goes through the ledger.** Every posting is balanced double entry through `services/ledger.ts`. Never update balances directly or delete posted journals; corrections are reversals. Payment stays blocked while a voucher's GST check is pending.
7. **Decisions go through the approval engine.** Expenses, vendor choices, contract changes, permits and projects use `services/approvals.ts` (subject_type and subject_id), never a flag set from the screen.
8. **Permissions are checked on the server.** Every route checks its permission key. Search, Ask Pragathi and packs read data through `getAs` so a person never sees more than on the screens.
9. **No secrets in code.** The installation's keys live in GitHub secrets or Azure. A community's own keys (its Claude key, WhatsApp token, MSG91 key) are typed by its administrator in Settings, Integrations and stored encrypted with a key derived from `PRAGATI_SECRET` (`services/secrets.ts`); only their last four characters ever leave the server, and never into the audit trail or logs. Claude is called only through `services/ai.ts`, only when the community has `assistant_enabled`, within the configured limits, with contact details removed. WhatsApp and SMS go only through `services/messaging.ts`; a demo community's messages go only to its one test number.
10. **Main must stay green.** A push to main deploys to the pilot. Work on a branch, open a pull request, merge only when CI passes.

Also: screens use plain words in English and Tamil, phone first; every change is written to the audit trail.

## Working style

- Small pull requests, one change each, with tests.
- For anything touching migrations, `db.ts`, `ledger.ts`, `approvals.ts` or the isolation test, explain the change in the pull request so a person can check it against the rules above.
- When unsure how something behaves, write a test that shows it rather than guessing.
- Keep README.md and docs/ in step with the code you change.
