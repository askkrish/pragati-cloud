# Security and the DPDP Act

Not legal advice. The contracts and notices below should be reviewed by a lawyer before the first paid community goes live.

## Who is responsible for what

Under the Digital Personal Data Protection Act, 2023 and its Rules (notified November 2025, with most obligations in force from May 2027):

- **Each association is the data fiduciary** for its residents' data. It decides why the data is collected and who sees it.
- **We are the data processor.** We process residents' data only on the association's instructions, under a written data processing agreement.
- In the customer-cloud tier the association also owns the Azure subscription; we act under the AMC and Azure Lighthouse access that the association can revoke.

## What the platform does to support the association's duties

| Duty | How Pragati Cloud supports it |
| --- | --- |
| Collect only what is needed | Phase 1 stores names, mobile numbers, optional emails, home and ownership details, committee roles. No Aadhaar, PAN or bank account numbers. |
| Security safeguards | Isolation by row-level security; encryption in transit (TLS 1.2+) and at rest (Azure-managed keys, storage infrastructure encryption); no public database or storage endpoints; managed identities instead of passwords; WAF; least-privilege database roles; append-only audit trail. |
| Access on a need-to-know basis | Roles per community, limited to a block or phase where needed. Owners see their own homes; other residents' phone numbers are hidden from them. |
| Records of processing | Every change is in the audit trail with who, what and when; it cannot be edited or deleted, even by the schema owner. |
| Data principal requests (access, correction, erasure) | Administrators can correct records and archive people. The full export answers access requests. Erasure that conflicts with the association's legal record-keeping (ownership history, approvals) needs a policy decision per association. |
| Breach notification | Front Door, database and Key Vault logs go to Log Analytics for 365 days in production (the DPDP Rules want at least a year from 13 May 2027). A breach runbook and the notices (to the Board within 72 hours, to affected residents, and to CERT-In within 6 hours) are to be written with the lawyer. |
| Retention | Backups 35 days; deleted files recoverable for 30 days. Per-association retention periods to be set in the processing agreement. |
| Data in India | All three tiers default to Central India, with geo-backups in South India. |

## Before the first paid community

| Item | Done in the code | Still needs |
| --- | --- | --- |
| Data processing agreement | A draft for associations and operators, with the sub-processors and the DPDP Rules' timelines: [data-processing-agreement.md](data-processing-agreement.md) | A lawyer's review; the company's legal name and address |
| Privacy notice for residents, English and Tamil | – | Written with the lawyer, from the agreement |
| SMS sign-in | MSG91 sender hardened and tested ([sms-sign-in.md](sms-sign-in.md)) | Krish: DLT registration, MSG91 account, the key in Key Vault |
| Own web address | Pilot binds listed addresses with free certificates; demo communities answer at `<slug>.<domain>` ([custom-domain.md](custom-domain.md)) | Krish: buy the domain, add two DNS records per address |
| Tamil wording | Every screen phrase has Tamil; glossary for the reviewer ([tamil-review.md](tamil-review.md)) | A native speaker's reading |
| Penetration test | Internal review done and its fixes made ([security-review-2026-12.md](security-review-2026-12.md)); brief for the firm ([pentest-scope.md](pentest-scope.md)) | A CERT-In empanelled firm, on a staging copy |
| Restore drill | Monthly drill that restores, checks and cleans up ([restore-drill.md](restore-drill.md)) | Reading the first run's result in GitHub Actions |
| Breach runbook and alerts | Logs kept a year in production | The runbook, notices and Azure Monitor alerts |
| Production hosting | `modules/pragati` ready, not applied | A signed client, then applying it with the Azure owner present |

## Reporting a security problem

Email the security contact listed in the service agreement. Do not open a public issue.
