# Data processing agreement: what it commits the platform to

The draft agreement for clients is a shared document: [Pragati Cloud: Data Processing Agreement (draft)](https://claude.ai/artifact/NWvHjibuSc9wpxhpsfk5LR) (ask Krish for access). It is written for a lawyer's review against the DPDP Act, 2023 and the DPDP Rules, 2025 (most obligations in force from 13 May 2027), and is not signed with anyone yet.

The association (or the owner of a site) is the Data Fiduciary; the company providing Pragati Cloud is the Data Processor; an operator that signs for its client sites is a Processor with us as its sub-processor.

## Promises in the draft that the code and hosting must keep

Change any of these and the agreement has to change too.

| Promise | Where it lives |
| --- | --- |
| Each community's data kept apart by the database | Row-level security on every community table; `test/isolation.test.ts`; the restore drill's check |
| No data sold, used for ads or used to train AI models | Claude only through `services/ai.ts`, per question, with contact details removed |
| Data stored in India (Central India, backups in South India) | `modules/pragati` (production). The only processing abroad is Ask Pragathi, when a community switches it on |
| Sub-processors: Microsoft Azure, MSG91, Anthropic (Ask Pragathi only) | Adding one needs 30 days' notice to every client: tell Krish before adding any service that sees community data |
| Logs and the audit trail kept at least a year | Log Analytics `retention_in_days = 365` in production; the audit trail cannot be deleted |
| Backups 35 days, copied to a second region; a restore drill every month | `modules/pragati` backup settings; `.github/workflows/restore-drill.yml` |
| Breach notice to the client within 24 hours (draft figure); CERT-In within 6 hours | The breach runbook (to be written) |
| Gate visitors' names and numbers removed after 90 days | `platform.purge_gate_details(90)`; the period may change after the lawyer's view on Rule 8 |
| Not collected: Aadhaar, individuals' PAN, bank or card numbers, health data | No such fields; do not add them without a written agreement with the client |
| A full export of a community within 30 days of the end; erasure within 90 days | The community export; erasure is a platform script to be written before the first contract ends |
| Independent security test before go-live and every year | [pentest-scope.md](pentest-scope.md) |
