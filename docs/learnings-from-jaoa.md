# What we carried over from JAOA Pragati

JAOA Pragati runs one 50-flat building. It keeps the whole workspace as one JSON document, which was right for a single community and is the main thing this rebuild replaces. Its code was read, not changed.

| JAOA Pragati | Pragati Cloud |
| --- | --- |
| One JSON document per workspace | Proper tables, one community per row, row-level security |
| Fixed roles (committee, Appu, Akash, Dinesh, owner, resident, viewer) in code | Roles each community defines from a list of permissions, optionally for one block or phase |
| Unanimous approval switch | Approval rules as settings: subject, amount band, place, stages, mode. A new community starts with JAOA's rule: every committee member approves |
| Proposer's vote counts as approval | Kept, per rule |
| Voters frozen at proposal; leavers stop counting | Kept; requests are also re-checked when someone leaves |
| Objection needs a note; votes can change | Kept |
| President, Treasurer or administrator can approve with a signed letter | Kept as the "approvals.override" permission, given to office bearers; a rule can switch it off |
| One open approval per subject | Kept |
| Apply the approved change to a copy first | Approval requests are separate from the change; future modules apply their change only after approval, in one transaction |
| Audit list inside the document | Append-only table, protected by triggers and grants |
| Email and password accounts with app_metadata flags | Mobile number and one-time code; sessions per community |
| Single block | Federation, phases, towers, wings, floors, streets, villas, shops, facilities |
| Owner and viewer permissions checked across UI, search, downloads, Ask Pragathi | Enforced in the API and the database; files always download through an access check |
| Tamil PDFs, phone-first screens | Phone-first web app with English and Tamil; PDFs come with the reporting modules |
| Nightly backups of the document | Point-in-time database backups for 35 days, geo-copied; full export per community |

## Still to carry over (Phase 2 and later)

Done in Phase 2, module 1 (operations): routines with versioned schedules, missed and late work, skips with reasons, blocked checks raising work orders, service requests with owner-visible and staff-only updates, incidents, maintenance, projects, and the asset and AMC register.

Done in module 2 (procurement): vendors, quotations with the GST basis and terms, like-for-like comparison checks, single-quotation justification, vendor choice through approvals, and vendor reviews. JAOA's AI comparison and public vendor research come with Ask Pragathi.

Done in module 3 (finance): JAOA's cash book, dues, bills, vouchers, journals, period close, statement reconciliation and reports, rebuilt as a double-entry ledger with billing plans for many blocks, owners' payment reports and Tally export.

Done in module 4 (notices, records and packs): JAOA's notices, document register, weekly committee report and owners' update, now with audiences and places, versions and review dates, and print-ready pages in English or Tamil in place of server-made PDFs.

Done in module 5 (Ask Pragathi): JAOA's assistant, rebuilt so that it answers through the same API and permissions as the screens rather than from a copy of the workspace, with contact details removed, a community-level switch, per-person and per-community limits, and a log of every question with its cost.

Done in modules 6 and 7, after a line-by-line check of JAOA's code: project delivery (requests for quotation, contract, change orders, milestones, handover), asset service logs, GST verification on vouchers, permits for terrace and renovation work, ageing decisions, search, QR labels, offline checks and an installable app, the end-of-day summary and the AGM pack, notice templates, voucher import, answer ratings and drafted requests in Ask Pragathi, and help and feedback.

Done in module 8: JAOA's scanned register import and verified quotation intake, now reading quotations, invoices and register pages into forms the person confirms; voice entry in Tamil and English; profile photos; and each person's own home screen.

## December 2026: how a committee works with one site manager

At JAOA, a committee of twelve, each with an area of responsibility, works through one facility manager (Appu). Twelve people each asking him for things directly does not work: he cannot tell what comes first, and nobody can see why something slipped. The answer agreed at JAOA, from 1 January 2027, is now in both systems; in Pragati Cloud it is Phase 5:

| At JAOA | In Pragati Cloud |
| --- | --- |
| Twelve committee portfolios, each with an owner | **Areas**: twelve to start with, each with an owner on the committee and a history of owners with reasons. Jobs, planned checks, assets and renewals fall into an area by their own choice, their asset's kind, their contract's kind, their kind of work, or the words of their title (JAOA's keyword matching). |
| Appu's one ranked 15-day list, agreed at each review | **The list**: ranked work for the site manager, agreed at each review (15 days by default, 7 to 31), each item with what will be done and by when. |
| Members ask, the coordinator ranks | Members ask through the **queue** (`plan.request`); only people who steer the list rank it (`plan.steer`: office bearers and a new **coordinator** role). Every change between reviews keeps its reason. |
| Safety fast lane | A job flagged as a safety matter goes to the top and stays there until it is closed; nothing can be put above it, and it cannot be taken off while open. |
| The 15-day review pack | The **review pack**: the list from start to end with what became of each item (done, carried, taken off, late), the changes with their reasons, by area, what members asked for, and how many daily updates were posted. Printable. |
| Appu's end-of-day update | The **daily update**: drafted from the day's records (jobs finished and raised, the list's progress, checks, safety still open), with the site manager's note; due from 18:00; the committee's reads are recorded. |
| Renewals to the portfolio owner | Renewals show their area and owner; the owner sees them on their home. |
| Handover reviewed by the portfolio owner | The handover form suggests the job's area owner to check and accept the work. |
| Akash left; his work went to Appu | When someone is archived, their open jobs wait to be reassigned, their planned checks pass to the backup, and the areas they owned wait for a new owner, each with a note. |

Everything in JAOA Pragati now has a home in Pragati Cloud. What remains before real communities is tracked in [security-and-dpdp.md](security-and-dpdp.md): the code side of each item is done; what is left needs Krish, a lawyer, a Tamil reader or an outside firm. These modules plug into the approval engine through `subject_type` and `subject_id`, as work orders already do.
