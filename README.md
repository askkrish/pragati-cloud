# Pragati Cloud

A community management platform for apartment associations, gated communities and townships. Each community names its own platform, the way Jains Ansruta has **JAOA Pragati**: Palm Meadows gets *Palm Meadows Pragati*, Riverside Greens gets *Riverside Greens Pragati*.

This is a new codebase. JAOA Pragati keeps running unchanged; this repository carries over what worked there (see [docs/learnings-from-jaoa.md](docs/learnings-from-jaoa.md)) and rebuilds the foundations for many communities of any shape.

## The rebuild, phase 1: foundation and new look (December 2026)

The platform is being rebuilt to the blueprint of 4 December 2026 so that a facility management company (an operator, such as JLL) and an owners' association can run the same mixed-use campus on it. Phase 1 changes the structure and the look; the engine underneath (separation per site, double-entry books, approvals, audit, Tamil, offline checks, reading documents) stays.

| Area | What works |
| --- | --- |
| Operators, contracts and clients | An operator runs sites for its clients under service contracts: operator → client → contract → the sites it covers. Operator data is fenced by `app.operator_id` the way site data is fenced by `app.tenant_id`. A site sees only the contracts that cover it. |
| Access by contract and shift | An operator's people on a site hold their roles under the contract: the day it stops being live, their access to the site ends. A role can be limited to a shift (with a grace period); off shift, the person sees only an "off duty" screen with their next shift. |
| Homes, shops and offices | Each unit type says what the space is for. Companies occupy offices and shops; their admin opens to "My premises" and raises requests for them. |
| A home per role | Guard (Gate), housekeeping (My rounds, in Tamil), technician (My jobs), supervisor (My team today), helpdesk (Inbox), site manager (Site today), committee (Decisions and health), treasurer (Money), owner or tenant (My home), office or shop admin (My premises). Each leads with what needs that person now, most urgent first. |
| Two SLA clocks on every job | Response (raised to assigned) and fix (raised to done), with targets from the live contract. The time strip under each job turns amber with a quarter of the time left, red when past it. |
| Site scorecard and portfolio | Requests fixed and answered within time, planned checks on time, open and late jobs, read straight off the jobs. The operator's office signs in at its own address and sees every site under a live contract, weakest first, measured only on the services it was hired for, with renewals. |
| New look | Anek type for English, Tamil and Hindi; deep indigo for structure, one action colour, green, amber and red only for time. The operator's name on top, the site below, "runs on Pragati Cloud". Clean white by default; each person can choose soft sky, warm sand, mint or dark, and a larger text size, on their own device. |
| Demo campus | Riverside Commons, Chennai (made up): three towers, a retail arcade and an office block, run by the made-up Demo Facility Services, with a person for every role and 30 days of jobs and checks. On the pilot's shared address, visitors pick a role to sign in as with one tap, and can switch to the other demo communities or the operator's portfolio. |

## The rebuild, phase 2: jobs, gate and workforce (December 2026)

A full day on the campus, from the guard's morning check-in to the supervisor's sign-off.

| Area | What works |
| --- | --- |
| One job path | Every job shows where it is (raised, assigned, work started, done, checked and closed, each with its time) and, for requests and incidents, both clocks against the site's targets. Marking a job done asks for a photo of the finished work. |
| The gate | The guard logs a visitor (guest, delivery, cab, service, daily help, vendor), chooses the home or office by its number and the question goes to that home's or office's app; the answer appears on the guard's screen. Homes and offices invite guests ahead with a 6-digit pass (one visit, or many for daily help); the guard lets them in with the code. The guard sees which home a visitor is for, never who lives there. Visitors' names and numbers are removed after 90 days. |
| Check-in | Staff on shifts check in with a selfie; the phone's location is checked against the site (within 400 m on the campus), and minutes late are counted from the shift's start. Check-out at the end. Only the supervisor can open the selfies. |
| Roster | The usual shift for each person, with leave, swapped and extra shifts by day. A day off takes away the site's access for that shift; an extra shift gives it. |
| Patrols | Checkpoints with printed QR labels (and NFC tags where the client pays for them). The guard scans each one with the phone; when every checkpoint of a round is scanned, the round is recorded as done. |
| Shift handovers | At the end of a shift, one handover per team: what the next shift needs to know and open issues. The next shift takes it over; the supervisor signs it off. |
| Supervisor and site manager | Attendance against the roster (in, late, not checked in, on leave), handovers to sign off and patrol progress on "My team today"; staff in and visitors inside on "Site today". |
| Demo day | The campus has 30 days of gate entries, check-ins, checkpoint scans and handovers, topped up every hour. Two deliveries are always waiting for a home's answer; last night's security handover waits for the day guard, Murugan, who is left to check in himself so the check-in can be shown. |

## The rebuild, phase 3: money, buying and bookings (December 2026)

A month closed: bills raised, collected, paid and reconciled.

| Area | What works |
| --- | --- |
| Bills by occupier type | A billing plan charges homes, shops or offices (or both) and addresses each bill to the owner or to the company or tenant occupying the unit. Every posted bill has its own number and can be printed. |
| CAM on actual costs | Shared costs (CAM) for shops and offices can be a share of what was actually spent: the period's costs on the chosen accounts, booked to the block the plan covers, plus a margin, split by area, with GST at 18%. The bill shows the area, the share and the costs it came from. |
| The operator's invoice | The operator's office raises each site's monthly invoice: the fee, less a service credit worked out from the site's service levels the month before (requests fixed within time and planned checks on time, against the contract's target), plus GST. The site sees it only once issued. Only the treasurer accepts it, which raises a payment voucher (with TDS) through the approval rules, or disputes it with a reason. Paying the voucher marks the invoice paid for both sides. The database keeps each side to its own part. |
| Bills to pay | The operator's invoices and vendors' bills in one list: with the committee, approved to pay, paid. |
| Closing the month | Five steps on one screen: bills raised, money collected, bills paid, every bank account matched, then the books closed through the month's end. It shows what is left in each step before closing. |
| Buying | Every purchase at its step, from asking for quotes to paid in full, with the contracts that run the site (the operator's monthly fee and the state of its latest invoice) and what each vendor has been paid this year. |
| Bookings | The party hall, courts and the meeting room: hours, slots, longest booking, how far ahead, how often a home or office may book, a fee per booking or per hour, a refundable deposit, and whether the desk confirms first. Homes see when a facility is free, not who booked it. Fees and deposits go on the unit's dues through the ledger. They come back on a timely cancellation, the fee is kept on a late one, and the deposit comes back after the booking, less anything kept for damage, with the reason. Overlapping bookings are refused in the database. |
| Demo month | On the campus, November is ready to close: bills raised, collected, the bank matched. December's bills are out, including CAM on November's costs for the office block and the arcade. Demo Facility Services' December invoice is paid at the campus and waiting at Palm Meadows; Maple Court's is ready for the operator's office to raise. There is a purchase at each step of Buying, four weeks of bookings, and a party hall request waiting for the desk. |

## The rebuild, phase 4: scorecards and the demo campus (December 2026)

How each site was looked after, month by month, for the operator and for the committee alike.

| Area | What works |
| --- | --- |
| Site scorecard | A calendar month against its targets: requests answered and fixed within time and planned checks on time (against the contract's target), patrol rounds with every checkpoint scanned (95%) and rostered shifts attended (98%). Each target shows as a bar with its target and whether it was met or by how much it fell short; the months before it, month by month; where it fell short (the late requests and the planned checks missed, skipped, blocked or late); jobs by kind of work; the gate, bookings and, for those who see the books, collection. A module a site does not use (check-in, patrol checkpoints) is not measured, so it never counts against the site. For the committee and those who run the site; not for residents. |
| Portfolio by month | Each site's last month and this month so far: how many targets were met and the service credit it earns the client on the contract's terms; a list of what needs attention (targets missed, jobs late now, invoices not raised or disputed, renewals due); each site opens to its scorecard. |
| The client's monthly report | One report, printed by the operator for its client and opened by the committee on the site: the targets, the service credit and the invoices it touches (the invoiced figures beside today's), the month in figures, month by month, jobs by kind of work, what fell short, incidents and what comes next month. A site run by its association gets the same report without the contract parts. The fee and the credit are for those who see the books; the operator never sees the site's collections. |
| AGM pack | The annual pack becomes the AGM pack: a draft agenda (with the operator's contract renewal on it when it ends), the year's scorecard month by month, the operator's contract and invoices, and draft resolutions (accounts, auditor, budget and charges, the contract) with blanks for the meeting. |
| Demo campus | Riverside Commons has at least 60 days of history from the first of a month (jobs, planned checks, patrol scans, check-ins with an occasional absence, the gate, handovers and court bookings), the older month a little weaker than the recent one. Each generator fills the days before its earliest record once, then tops up every hour. |
| Demo scripts | 15 minutes for each buyer, the operator and the association, and a route for both together: [docs/DEMO.md](docs/DEMO.md). |

## The rebuild, phase 5: how a committee works with one site manager (December 2026)

Learnt at JAOA, where twelve committee members work through one facility manager ([docs/learnings-from-jaoa.md](docs/learnings-from-jaoa.md)).

| Area | What works |
| --- | --- |
| Areas and owners | Twelve areas to start with (electrical, water, civil, lifts, fire, security, housekeeping, amenities, governance, finance, staff, compliance), each with an owner on the committee and a history of owners with reasons. Jobs, planned checks, assets and renewals fall into an area by choice, by their asset's or contract's kind, by their kind of work, or by the words in their title. Office bearers rename, add and reassign areas. |
| The list | One ranked list of work for the site manager, agreed at each review (every 15 days by default): what will be done and by when, the area and its owner, late items marked. Committee members ask through the queue; office bearers and the committee coordinator rank it and change it between reviews, always with a reason. |
| Safety first | A job raised or flagged as a safety matter goes to the top of the list and stays there until it is closed. |
| Review pack | The list from start to end with what became of each item, the changes and their reasons, by area, what members asked for and the daily updates posted; printable. |
| Daily update | The site manager's end-of-day post, drafted from the day's records, with a note; the committee sees who has read it. |
| Homes | The site manager's home has the list and the update due from 18:00; the committee's home has the list, the latest update and the areas they own with renewals coming due. |
| Nothing left with someone who left | Archiving a person unassigns their open jobs, passes their planned checks to the backup and frees the areas they owned, each with a note. |
| Before real communities | SMS sign-in hardened and tested; own web address ready in Terraform; Tamil for every screen; internal security review and the brief for an outside test; a monthly restore drill; a draft data processing agreement. See [docs/security-and-dpdp.md](docs/security-and-dpdp.md). |

## Demo readiness: integrations, ratings and polls (December 2026)

| Area | What works |
| --- | --- |
| Settings, Integrations | The administrator pastes the community's Claude key (for Ask Pragathi and document reading), WhatsApp Cloud API token and phone number ID, and MSG91 key and sender, each with a test button. Keys are encrypted at rest and shown only by their last four characters. Without a key of its own, a community uses the installation's. |
| Messages | Five events can send a WhatsApp or SMS message: a visitor waiting at the gate (to the home), a notice published (to its audience), a request done (to its raiser, with a link to rate it), the daily update (to the committee) and a poll opened (to its audience). Each is sent after the change is saved, retried, and logged with its outcome. Anyone can stop these messages under Your account; sign-in codes go by the community's WhatsApp or SMS when set up. A demo community's messages go only to one test number. See [docs/whatsapp-and-sms.md](docs/whatsapp-and-sms.md). |
| Ratings | The person who raised a request rates it (1 to 5 stars and a comment) once it is done. The site manager's and the committee's homes show the average, the share of happy residents and the latest comments. |
| Polls | Office bearers ask a question with up to ten answers, for everyone, owners or the committee, in the whole community or one block; one vote a person, changeable until it closes; results as votes come in or only after it closes. Open polls show on the resident's home and on the notice board. |
| Short address | The pilot answers at https://mpb-pragati.vercel.app, a proxy to the Azure address ([docs/custom-domain.md](docs/custom-domain.md)). |

## What the original Phase 1 delivered

| Area | What works |
| --- | --- |
| Communities kept apart | Every row carries its community; PostgreSQL row-level security limits each request to one community; foreign keys include the community, so records can never point across. Tested table by table. |
| Any shape of community | A property tree of any depth with any names: federation or community → phase or zone → block or tower → wing or sub-block → floor or street → unit. Units of any type (studio to penthouse, villa, row house, plot, shop, office) with carpet, super and plot area, undivided land share, parking and meters. Shared facilities such as a golf course belong to the place that owns them. |
| People and ownership | Joint owners with percentage shares (never above 100%), tenants and family, sales that keep the ownership history. |
| Bulk set-up | Import a whole community from a spreadsheet saved as CSV. A preview runs every row and names each bad row; nothing is saved unless every row is clean. |
| Roles and access | Each community defines its own roles from a fixed list of permissions; a role can be given community-wide or for one block or phase. Nobody can give access they don't have; the last administrator can't be removed. |
| Committees and approval rules | An apex committee or federation council with block, phase and tower committees. Approval rules are settings: by subject, amount band and place; one to five stages; unanimous, majority, a set number or any one member. JAOA's rules carry over: the proposer's vote counts, people who leave stop counting, objections need a reason, office bearers can record a signed letter. |
| Sign-in | Mobile number and a one-time SMS code. Codes and session tokens are stored only as hashes; a session works only on the community it was made for; idle sessions lapse after 7 days. |
| Own name and look | Platform name ("<name> Pragati"), colour, logo, languages. English and Tamil screens. |
| Records | Append-only audit trail of every change; a full data export per community. |
| Azure | Terraform for the shared cloud, a dedicated installation and an installation in a customer's own subscription. |

## Phase 2, module 1: operations

Carried over from JAOA Pragati's daily operations, projects, service requests and asset register, and rebuilt for many blocks.

| Area | What works |
| --- | --- |
| Daily checklist | Routines due daily, on chosen weekdays, monthly (including "last day"), quarterly, half-yearly, yearly or once, each with an optional time window. Staff mark a check done, started, skipped (with a reason) or blocked; a day with nothing recorded after its window is missed, and work recorded after the window is late. Readings, reference numbers, photos and remarks can be required per routine. |
| Schedule history | A schedule change applies from today or a later day; past days are always judged by the schedule that applied then. |
| Work orders | Service requests raised by owners and residents for their own home, incidents, maintenance and projects. Status moves with the reason where it matters (on hold, done, reopened, cancelled); the person who raised a request confirms the fix. Updates can be staff-only; residents never see staff-only notes, estimates or staff names. A blocked check can raise a work order. Spending goes through the community's approval rules. |
| Assets and renewals | Lifts, generators, pumps, STPs and other equipment by place, with AMCs, warranties, insurance, licences and inspections. Renewing keeps the old record; overdue and due-soon items show on the home page. |
| Access | Operations permissions per role and per block: committee members see, facility managers set up and assign, staff without full view see only what is given to them. |

## Phase 2, module 2: procurement

| Area | What works |
| --- | --- |
| Vendors | A directory per community with kinds of work, contacts and GSTIN; vendors can be put on hold or blocked, with the reason recorded. |
| Quotations | Recorded against a work order with the GST basis, scope, exclusions, time, warranty, validity and payment terms, and the quotation itself. A revised quotation replaces the earlier one, which is kept. |
| Comparison | Side by side, with the total including GST where it can be known. No quotation is called the lowest until all show the same GST basis, and the terms each one leaves out are listed for follow-up. |
| Choosing a vendor | A reason is always recorded; a single quotation needs a justification; lapsed quotations and blocked vendors cannot be chosen. The choice goes through the approval rules as "choosing a vendor", carrying the comparison. |
| Reviews | Quality, time and value scores after the work is done; a low score needs a comment. |

## Phase 2, module 3: finance

Full books for each community, as agreed in the commercial plan, with export to Tally.

| Area | What works |
| --- | --- |
| Books | Double entry with a standard chart per community (general, corpus and sinking funds; receivables kept per home). Every entry balances and is permanent; corrections are reversals. Closed periods and each bank account's reconciled-through date are enforced by the database itself. |
| Billing | Plans by area (carpet, built-up, super built-up, plot or UDS), by kind of home, or a flat amount; monthly to yearly; for the whole community or one block or phase. A billing run is a draft until posted, and runs once per period. |
| Dues | Each home's statement and balance; payments settle the oldest charges first; ageing in 30-day bands. Owners see their own homes only, pay by UPI with the amount filled in, and report payments with the UTR for the treasurer to confirm. |
| Vouchers | Prepared by the facility manager, decided by the approval rules for spending, paid by the treasurer with TDS deducted where it applies. The same vendor invoice cannot be paid twice. |
| Bank | Import a bank statement (CSV), match it automatically by reference and amount, match the rest by hand, then lock the account up to that day. |
| Reports | Income and expenditure (also for one block), balance sheet, trial balance, cash and bank, dues by home, billing and collection, budget and actual, day book; each downloads for Excel. Tally ledgers and entries download as XML. |
| Roles | A Treasurer role keeps the books; committees and auditors read them; facility managers prepare vouchers. |

## Phase 2, module 4: notices, records and report packs

| Area | What works |
| --- | --- |
| Notices | For everyone, owners, the committee or staff, across the community or for one block or phase. Publish now or at a set time, pin, take down on a date, attach a PDF or picture, withdraw with a reason. Residents see what is new; the publisher sees how many have opened it. |
| Records library | Bye-laws, minutes, AGM papers, accounts, audit reports, insurance, licences, contracts, plans. Each document is seen by everyone, owners, the committee or the finance team; new versions keep the old ones; review dates flag licences and policies that need renewing. Files always download through the access check. |
| Weekly committee pack | Checks done and missed by kind of work, work opened and closed, the oldest open work, renewals, approvals waiting and decided, cash and bank, payments and dues. Each part appears only for those allowed to see it. |
| Owners' monthly update | Checks done, requests fixed and how fast, work completed, collection rate, notices: counts only, no names or amounts. |
| Printing | Packs, statements of dues and payment vouchers open as A4 pages to print or save as PDF from the browser, which shapes Tamil correctly. Voucher pages carry signature lines. |




## Phase 2, module 6: project delivery and controls

| Area | What works |
| --- | --- |
| Project delivery | Requests for quotation with the written scope, reply date and vendors asked. After the vendor choice is approved, the contract (never above the approved amount) and its signed copy; an agreement made before the platform can be recorded with a note. Change orders in amount and time go through the approval rules; the committed amount and finish date include only approved changes. Milestones with payments; paid and pending vouchers against the work. |
| Handover | Tests, open defects, warranty, assets and a completion report, addressed to someone who looks after operations there. They accept it, which completes the work, or return it to be fixed. Contracted projects cannot be marked done any other way. |
| Asset service log | Services, inspections, repairs and statutory checks with the outcome and next due date; a failed check can raise a work order in the same step. Assets due for service are listed. |
| GST checks | The preparer records the vendor's GSTIN and invoice; only the treasurer verifies. A voucher with GST pending cannot be paid. A verified GSTIN fills in the vendor record. |
| Permits | Owners mark requests that need the committee's permission (terrace drilling or cabling, renovation, moving). Work cannot start without a permit in force; the committee grants it with conditions and an end date, declines it, or revokes it, which stops work in progress. |
| Ageing decisions | Approvals waiting longer than the community's setting (7 days unless changed) are flagged. |

## Phase 2, module 7: getting around, reports and the rest of JAOA

| Area | What works |
| --- | --- |
| Search | One box for requests and work, approvals, notices, records, homes, people, vendors, assets, routines and vouchers. Each source is read through the API as the person searching, so it shows only what their screens would. A reference such as WO-0012 opens the record. |
| QR labels | Printable labels for each place with checks; scanning one opens that place's checks for the day. |
| Installable and offline | The app installs on phones in the community's name and colour. Screens keep working without signal, and checks recorded offline wait on the phone (without photos) until they can be sent. Community data is never stored by the service worker. |
| Packs | An end-of-day summary, and an annual pack for the AGM: work by kind, time to fix requests, equipment services, projects with committed and paid amounts, decisions, and for those who see the books, income and expenditure, balance sheet, budget and collection. The weekly pack adds equipment due for service, incidents, project milestones and handovers waiting, and flags ageing decisions. |
| Notice templates | Standard notices (water or power off, lift outage, pest control, dues reminder, AGM) and the community's own, with fill-in fields such as {{day}}. |
| Voucher import | Up to 50 payments from a CSV saved from Excel or Google Sheets, checked line by line; saved only if every line passes, each sent for approval. |
| Ask Pragathi | References in answers open the record; copy and rate each answer; it drafts a service request for the asker's home, which they check and send themselves. Monthly usage and ratings for the committee. |
| Help and feedback | A short guide for each kind of person and a message form to the platform team. |

## Phase 2, module 8: reading documents, voice, photos and home screens

| Area | What works |
| --- | --- |
| Reading documents | With the assistant switched on, a quotation or invoice (PDF or photo) fills in its form: vendor, GSTIN, amounts, GST, scope, dates and terms. A GSTIN read from an invoice is recorded for the treasurer to verify. Values are checked before they reach the form (dates, amounts, GSTIN format), anything unclear is listed, and nothing is saved until the person saves the form. |
| Paper registers | A photo or scan of a register page is read into rows (or typed in), each matched to a routine for the person to confirm, then recorded as checks under exactly the same rules as the check sheet, all together or not at all. The scan is kept as the evidence for each entry, and the same page cannot be entered twice. |
| Voice | A microphone button on requests, check remarks, work updates, drafted requests and Ask Pragathi listens in the app's language (Tamil, English or Hindi) and fills the text for the person to check. The phone's own speech service turns speech into text. |
| Profile photos | People add their own photo, made small and square on the phone (which also drops the location stored in camera pictures). Photos show where names do; those who manage people can change or remove one. A removed photo is no longer shown to others. |
| Home screen | Each person orders and hides the panels on their home screen; the arrangement is kept with their account, so it follows them to any phone. |
| Limits and cost | Document reads count toward the community's monthly assistant limit, with 40 reads per person per day (`READ_DAILY_LIMIT`); each read is logged with its token counts. `READ_MODEL` can choose a different model for reading. |

## Phase 2, module 5: Ask Pragathi

Questions in plain words, in English or Tamil, answered by Claude from the community's own records.

| Area | How it works |
| --- | --- |
| What it can see | Only what the person asking may see. Each lookup the assistant makes is an ordinary request to the app's own API with the asker's session, so it passes the same permission checks and row-level security as the screens. It can read dues, requests, work orders, quotations, assets, renewals, vendors, approvals, notices, the records library's titles, packs and, for those allowed, the books and reports. |
| What it cannot do | Change anything: it has no write lookups. Lookups are a fixed list; ids are checked, so a lookup cannot be steered to another address. |
| Privacy | Phone numbers, email addresses, UPI and bank details, and storage internals are removed before anything leaves the app. A community switches the assistant on in the app (Ask Pragathi, under More) after reading what is sent to the AI provider. Demo communities have it on. |
| Cost | Haiku by default (`ASK_MODEL`), with the instructions and lookup list cached. Each question is logged with its token counts. Limits: 25 questions per person per day and 1,500 per community per month (`ASK_DAILY_LIMIT`, `ASK_MONTHLY_LIMIT`). |
| Switching it on | Add the `ANTHROPIC_API_KEY` repository secret in GitHub; the next deploy passes it to the app as a Container Apps secret. Without it the assistant is off everywhere. |

## Running it locally

Needs Node 22 and PostgreSQL 16.

```sh
npm install
npm run db:setup -- postgres://<admin>@localhost:5432/postgres pragati_dev   # roles, database, migrations
cp .env.example .env                                                         # then paste the printed DATABASE_URL_* lines
node --env-file=.env --import tsx seed/samples.ts                            # the sample communities and the demo campus
npm run build && node --env-file=.env dist/server/main.js
```

The app does not read `.env` by itself, so pass `--env-file=.env` (or export the values). Open http://riverside-commons.localhost:8080 (the demo campus: choose a role on the sign-in page), http://demo-fs.localhost:8080 (the operator's portfolio: 90000 50100), or the older samples http://maple-court.localhost:8080, http://riverside-greens.localhost:8080 and http://palm-meadows.localhost:8080 (administrators 90000 10001, 90000 20001 and 90000 30001). Demo communities show the sign-in code on screen. All sample data is invented.

`npm test` runs 169 tests against a fresh database (set `TEST_ADMIN_URL` if your admin login differs).

Taking the project over, or working with Codex: read [AGENTS.md](AGENTS.md) and [docs/HANDOVER.md](docs/HANDOVER.md).

## Layout

```
db/migrations/      SQL schema, row-level security, sign-in and platform functions
server/src/         API (Fastify, TypeScript)
  services/         approval engine, ledger, SLA clocks (sla.ts), monthly scorecards (scorecard.ts), the monthly report
                    and AGM draft (reports.ts), CSV import, files, audit, storage
  routes/           one file per area; now.ts (each role's home), operator.ts (portfolio), site.ts (shifts, companies),
                    scorecard.ts (scorecards and the monthly report, both sides)
web/src/            phone-first web app (React); pages/Homes.tsx (role homes), pages/Portfolio.tsx, pages/Scorecard.tsx, theme.ts (backgrounds)
seed/               synthetic sample communities; campus.ts (Riverside Commons and Demo Facility Services); history.ts (how far back)
scripts/            database set-up, onboarding command
infra/azure/        Terraform module and the three installation types
test/               isolation, sign-in, permission, approval and property tests
docs/               architecture, security and DPDP, onboarding, learnings from JAOA, demo scripts
```

## Onboarding a community

See [docs/onboarding-a-community.md](docs/onboarding-a-community.md). In short:

```sh
npm run platform -- create palm-meadows "Palm Meadows" "Palm Meadows Township Federation" Chennai federation "Palm Meadows Township" "Vasanthi Murthy" 9000030001
```

Then the community's administrator signs in, checks the platform name and colour, and imports the units.
