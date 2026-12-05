# Architecture

## One codebase, three ways to host it

| | Shared cloud | Dedicated | Customer's cloud |
| --- | --- | --- | --- |
| Where | Our Azure subscription | Our Azure subscription | The customer's Azure subscription |
| Database | One, shared by many communities | Its own | Its own |
| Who pays Azure | Us, in the subscription fee | Us, in a premium fee | The customer |
| Who runs it | Us | Us | Us, under an annual maintenance contract |
| Terraform | `infra/azure/envs/shared` | `infra/azure/envs/dedicated-example` | `infra/azure/envs/customer-cloud-example` |

Every installation runs the same image built from this repository. There is never a custom copy per client; differences are settings, roles and approval rules stored in the database. An installation in a customer's cloud receives the same releases as everyone else. Moving a community from the shared cloud to its own installation is an export from one and an import into the other: ids are UUIDs, so nothing collides.

## Request path

```
Browser ──HTTPS──▶ Azure Front Door + WAF ──▶ Container Apps (2–10 replicas) ──private network──▶ PostgreSQL 16
   <slug>.pragati.example     managed certificates,        Node 22, Fastify                       Flexible Server, zone-redundant,
   or the community's         OWASP rules, bot rules,       managed identity, no secrets           35-day backups, geo-copy
   own domain                 sign-in rate limit            in config                    ──▶ Blob Storage (private)
                                                                                         ──▶ Key Vault (private)
```

The app finds the community from the web address (`resolve_tenant`). Behind Front Door the original address arrives in `X-Forwarded-Host`; the app refuses any request without Front Door's own `X-Azure-FDID` value, so the container cannot be reached around the firewall.

## Keeping communities apart

Three independent layers, each tested:

1. **The database decides what is visible.** Every table with community data has row-level security switched on and forced. Each request runs in one transaction that sets `app.tenant_id` with `set_config(…, true)`, which ends with the transaction, so a pooled connection never carries a community into the next request. Without it, the app sees nothing. `test/isolation.test.ts` checks every such table, including any added later.
2. **References cannot cross.** Foreign keys include `tenant_id` (for example `(tenant_id, node_id) → property_nodes (tenant_id, id)`), so even a correct id from another community is rejected.
3. **The application role is narrow.** The app connects as a member of `pragati_app`: it owns nothing, cannot bypass row-level security, cannot change a community's address or hosting tier, cannot delete the audit trail, and cannot read sign-in tables at all. Sign-in works through five small `SECURITY DEFINER` functions. Onboarding uses a separate `pragati_platform` role that can create communities and read counts but not records.

## Operators above sites (the rebuild, December 2026)

A facility management company (an operator) runs sites for its clients under service contracts. The operator layer has its own fence:

```
operators ─┬─ operator_clients ── service_contracts ── contract_sites ── tenants (sites)
           └─ operator_staff (the operator's office: portfolio heads, back office)
```

* Operator tables carry `operator_id` and are limited by `app.operator_id`, set only for an operator's own signed-in office staff at the operator's address (`<slug>.<base domain>`, found by `resolve_operator`). `app.tenant_id` and `app.operator_id` are never set in the same transaction (`withTenant` clears one, `withOperator` the other).
* A site sees the contracts that cover it, and the operator and client named on them; `contract_sites` is visible to the site and to the operator, nobody else.
* The portfolio lists the operator's live contracts (operator-bound), then reads each covered site's scorecard in that site's own transaction (site-bound), as counts and percentages only. A site whose contract is not live is not opened.
* The operator's people on a site are people of that site with memberships naming the contract (`memberships.contract_id`, a foreign key to `contract_sites`, so a site cannot name another site's contract) and optionally a shift (`memberships.shift_id`). `loadActor` drops roles whose contract is not live or whose shift is not on, in the site's own time zone.
* Sessions belong either to a site or to an operator (`num_nonnulls(tenant_id, operator_id) = 1`), and work only at that address.
* The pilot's single shared address (`PRAGATI_DEMO_HOST`) lets a visitor pick a demo site or demo operator; the choice is a cookie checked against `app.demo_places()`, so real communities are never reachable that way.

## The gate and the workforce (Phase 2)

* **Gate.** `gate_passes` (made by a home or office: a 6-digit code, a window, one visit or many) and `gate_entries` (each visitor at the gate: waiting for the unit's answer, allowed or not, inside, left or turned away; approved by pass, in the app or by the guard on the unit's word, with a note). The guard's screens show unit labels only, never residents' names or numbers; a home or office sees only its own units' visitors. `app.purge_gate_details()` clears visitors' names, numbers and vehicles after 90 days (the demo refresh calls `platform.purge_gate_details` for every site).
* **Who is on shift.** `services/roster.ts` decides from the standing shift (the membership's `shift_id`) and the day's `roster_entries` (leave, a swapped or an extra shift). `loadActor` uses it, so leave takes away access for that shift and an extra shift gives it.
* **Attendance.** One row per person, roster day and shift: the check-in selfie (a file with purpose `attendance`, readable by `workforce.manage` and its owner), the phone's position and its distance from the site (`tenants.site_lat`, `site_lng`, `site_radius_m`), minutes late and the check-out.
* **Patrols.** `checkpoints` carry a random token (in the QR label's link, `/p/<token>`) and optionally an NFC tag's serial number; `routines.checkpoint_ids` lists a round's checkpoints in order. `patrol_scans` records each scan; when every checkpoint of a round has been scanned today, the scan route records the round's `routine_checks` row as done, so the planned-check scorecard counts it.
* **Handovers.** `shift_handovers`: one per shift, day and team (security, housekeeping, technical, general), written by the person on the shift, acknowledged by someone of the same team on the next shift, signed off by `workforce.manage`.
* New permissions: `gate.operate` (guards, supervisors, site and facility managers), `gate.view` (helpdesk, committee, auditor) and `workforce.manage` (supervisors, site and facility managers).

## Money, buying and bookings (Phase 3)

* **Bills by occupier type.** `charge_plans.space_uses` picks homes, shops or offices by their unit type; `bill_to` names the owner or the occupier (the organisation using the unit, or a tenant) on each bill. Posting a run numbers each bill (`billing_run_lines.bill_no`, `bill_to`). Receivables stay per unit, so an office's admin and a home's people see their own bills through `myHomes`.
* **CAM on actual costs.** A plan with basis `share` pools the period's spending on its `cost_account_ids` booked to its place (the whole site also takes costs booked to no place), adds `markup_pct`, and splits the pool by the chosen area among the units it covers. GST (`gst_pct`) is credited to the `gst_output` account. `draftRun` and `postRun` in `routes/finance.ts` do this for the route and for the demo seed.
* **Operator invoices.** `operator_invoices` carries both `operator_id` and `tenant_id`. The operator reads and writes its own; a site reads and updates only those addressed to it, once issued (never drafts). Triggers fix an issued invoice's amounts, start every invoice as a draft or issued, and let each side change only its own part (the operator issues and cancels; the site accepts, disputes and pays). Accepting raises a voucher through `createVoucher`, so the approval rules decide the payment; paying the voucher marks the invoice paid. The service credit comes from `periodScore` and `serviceCredit` in `services/sla.ts`. The operator's office writes its own trail to `operator_events`.
* **Bookings.** `facilities` gain booking rules; `bookings` holds each booking. A trigger, holding a lock per facility, refuses overlapping live bookings. Fees and deposits are posted with source `booking` (receivables, bookings income, deposits held), reversed or returned through the ledger. New permission `bookings.manage` (helpdesk, site and facility managers).
* **The month's close** (`routes/money.ts`) and **Buying** (`routes/buying.ts`) read existing tables only.

## Scorecards and reports (Phase 4)

* **The card.** `rangeCard` in `services/scorecard.ts` measures any run of days (`monthCard` a calendar month) in the site's own transaction: requests answered and fixed within time and planned checks on time come from `periodScore`; patrol rounds count a due round complete when every checkpoint was scanned that day, from the site's first scan; attendance counts each rostered shift (the standing shift on the membership, or the day's roster change; none on a day off) against check-ins, for each person from their first check-in or the day they joined, and from the site's first check-in. A measure with nothing to measure is null and never counts against the site. The month that holds today is measured to yesterday for planned work, shifts and rounds, and is marked partial.
* **Who sees it.** The site's routes (`/api/scorecard`, `/api/reports/monthly`) need `operations.manage` or `committees.view`; the site's collections only with the books (`canViewBooks`). The operator's routes (`/api/operator/sites/:id/scorecard`, `/report`) check the site is under one of the operator's own contracts in an operator transaction, then read the site in a site transaction (never both at once), with `money: false`.
* **The report.** `monthlyReport` in `services/reports.ts` takes the contract covering the month (a management contract first; the operator's own on its side), measures only the work it covers (`categoriesFor`), and works out the service credit on the contract's terms; an issued invoice carrying that month's credit is shown with the figures it was prepared on. The AGM pack adds the year's `rangeCard`, the months' `trend`, the contract and its invoices, and `agmDraft` (agenda and resolutions; nothing is sent).
* **Demo history.** `seed/history.ts` sets the start (the first of the month 60 days back); each campus generator fills the days before its earliest record once, then tops up. Charged bookings are made no earlier than 30 days back, so nothing is posted into a closed month.

## The committee's list (Phase 5)

* **Areas.** `app.areas` (number, name, scope, the kinds of work, asset and contract it takes, title keywords, owner) with `app.area_owner_changes` (from, to, from when, why). `app.area_for(area, category, asset kind, contract kind, title)` places anything: its own `area_id` first, then the asset's kind, the contract's kind, the kind of work, and last the area with most of its keywords in the title. It runs with the caller's rights, so the fence applies. `WORK_AREA()` and `CONTRACT_AREA()` in `services/plan.ts` are the SQL for a job and a renewal. A new community gets twelve areas when `platform.create_tenant` writes its template roles (trigger `roles_default_areas`).
* **The list.** `app.plan_cycles` (one active per community, by a partial unique index), `app.plan_items` (position, commitment, by when, cost, safety, removed) and `app.plan_changes` (added, moved, removed, safety; with the reason). Starting a list closes the previous one and records each item's outcome (done, carried, dropped; late). Open safety jobs are added at the top even if left out; a change that would put anything above safety work, move safety down or take it off while open is refused. Work orders gain `safety`, `safety_at`, `plan_requested_by` and `plan_requested_at`.
* **The daily update.** `app.daily_updates` (one a day, revisions counted, the drafted figures kept as posted) and `app.daily_update_reads`.
* **Who.** `areas.manage`, `plan.view`, `plan.request`, `plan.steer` and `daily_update.post`, given to the template roles in migration 0016, with a new `coordinator` role. The list covers the whole community, so it needs those permissions community-wide (`actor.can(perm, null)`); a role for one block can ask for work in that block. `/api/me` returns `wholeCommunity` for the screens.
* **Routes.** `routes/plan.ts`: `/api/areas` (list, add, edit, owner, assign), `/api/plan` (list, queue, changes, history), `/api/plan/requests`, `/api/plan/cycles`, `/api/plan/changes`, `/api/plan/review`, `/api/work/:id/safety`, `/api/daily-updates` (list, draft, post, read). Homes in `routes/now.ts`; renewals carry `area` and `mine`; the handover people list marks the area owner.

## Data model (Phase 1)

```
tenants ─┬─ tenant_domains
         ├─ property_nodes (tree: parent_id, ancestor_ids[], depth)  ─┬─ units ─┬─ ownerships ── people
         │                                                            │         ├─ occupancies ── people
         │                                                            │         ├─ parking_slots, meters
         │                                                            └─ facilities
         ├─ unit_types
         ├─ roles (permissions[]) ── memberships (person, role, scope node)
         ├─ committees (scope node, parent) ── committee_seats (person, position, dates)
         ├─ approval_rules (subject, amount band, scope) ── approval_rule_stages (committee selector, mode)
         ├─ approval_requests (rule snapshot) ── approval_stages ── approval_stage_voters ── approval_votes
         ├─ files (bytes in Blob Storage)
         └─ audit_events (append-only)
auth_private: users (mobile number), otp_challenges, sessions      ← not readable by the app
```

`ancestor_ids` is kept by triggers, so "everything in Block A" is one indexed query, and moving a block moves everything inside it.

## Approval routing

When a request is raised, the most specific active rule wins: a rule for the request's own place before one for a place above it, a rule for its subject before a catch-all, then priority, then the higher amount band. Each stage names a committee by selector:

- **nearest**: the block, phase or apex committee closest above the request's place
- **apex**: the managing committee or federation council
- **fixed**: a named committee

If two consecutive stages land on the same committee (a community-wide request where "nearest" is the apex committee), it decides once under the stricter requirement. The rule is copied onto the request, so editing a rule never changes a request already raised. Voters are frozen when a stage opens; someone who leaves the committee stops counting, and pending requests are re-checked when a seat ends.

## Sign-in

1. The visitor enters a mobile number. The reply is identical whether or not the number has access, so the page can't be used to find out who lives there.
2. If the number belongs to someone with access, a 6-digit code is sent by SMS (MSG91 with a DLT-registered template in production; see [sms-sign-in.md](sms-sign-in.md)). A reply from MSG91 that is not a success, an unreachable MSG91 or a 10-second wait is a failed send, which the person is told about. Only an HMAC of the code is stored. Limits: 3 codes per number per 15 minutes, 30 per address per hour, 5 attempts per code, 5-minute expiry; Front Door adds its own limit.
3. A correct code creates a session for that community only. The browser holds a random token in an HttpOnly, Secure, SameSite cookie; the database holds its SHA-256. Sessions end after 30 days, or 7 days unused, or at sign-out.

Changes also require an `x-pragati: 1` header, which browsers will not send cross-site without a CORS approval this API never gives.

## What comes next

Phase 2 builds on this foundation: billing (per sq ft, per unit type, per land share; block-only costs), facility bookings, UPI collection, the owner app, and the daily-work modules carried over from JAOA Pragati (projects, routines, procurement, notices, Ask Pragathi).
