# Internal security review, 5 December 2026

An internal review of Pragati Cloud before the first real community, done alongside Phase 5. It is not a substitute for the outside penetration test ([pentest-scope.md](pentest-scope.md)); it is what we checked ourselves, what we fixed, and what is still open.

## What was checked

| Area | How it was checked | Result |
| --- | --- | --- |
| Communities kept apart | `test/isolation.test.ts` and `test/operators.test.ts`; the restore check lists every table holding community data | 83 community tables, every one with row-level security switched on and forced (the one documented exception, `tenant_domains`, switched on, not forced). The app's login sees nothing until a community is chosen. |
| Permissions on every route | A scan for routes with no permission check of their own, then each one read | 19 routes flagged; each checks through a helper (`requestView`, `homeOf`, `recordCheck`, `seesDocument`, scope filters) or returns only non-personal lists (permission names, unit types). No gaps. |
| The new list, areas and daily update | Read and tested (`test/plan.test.ts`, 10 tests) | **Fixed**: someone given a committee role for one block could have seen the whole community's list, queue and daily updates. The list is now for roles that cover the whole community; a block member can still ask for work in their own block. |
| Sign-in | Code and tests | Only an HMAC of each code is stored; 5 attempts per code, 5-minute expiry, 3 codes per number in 15 minutes, 30 per address an hour; the reply is the same whether or not a number has access. Session cookie HttpOnly, Secure in production, SameSite=Lax; changes need the `x-pragati` header, which blocks cross-site requests. |
| SMS sign-in | Code and `test/sms.test.ts` | **Fixed**: MSG91 answers "200 OK" with an error inside for a wrong template, an empty balance or an unapproved sender, and the old code treated that as sent. People would have waited for codes that never came. Now a failed send says so, the log records MSG91's reason with the number masked, and the code and key never reach the log. |
| Browser protections | Headers from `@fastify/helmet` | Content Security Policy allows scripts only from the site itself, no framing (`frame-ancestors 'none'`), no plugins; HSTS on. Inline styles are allowed (low risk; the UI sets a few style attributes). |
| Uploads and files | Code | One file per request, size-limited; every download goes through an access check; files are private in Blob Storage, reached by the app's identity, never by a public link. |
| Secrets | Repository scan for keys, private keys and passwords | None. The GitHub deploy signs in to Azure by OpenID Connect; no Azure password or key exists. The client, tenant and subscription IDs in the workflow are identifiers, not secrets. |
| Packages | `npm audit --omit=dev` | One low-severity advisory (minimatch); **fixed** by moving to 11.0.10. Now 0. |
| Ask Pragathi | Code | Claude is called only through `services/ai.ts`, with contact details removed, only where the community switched it on, within limits; it reads through the same permission checks as the screens. |
| Backups | Restore drill ([restore-drill.md](restore-drill.md)) | Set up to run monthly and after any change to it; the first run follows this change. |

## Open items, in order

1. **Logs kept for a year.** The DPDP Rules (Rules 6 and 8, in force from 13 May 2027) want logs kept at least a year. Production's Log Analytics now keeps 365 days (was 90). The pilot keeps 30 days; it holds made-up data only. CERT-In's directions also ask for 180 days of logs kept in India: Central India meets both.
2. **Gate visitors' details are removed after 90 days.** Good for keeping little, but Rule 8(3) asks for personal data and its logs to be kept a year for the purposes it lists. A lawyer should say which wins for visitor logs before the first paid community; the period is one setting (`platform.purge_gate_details(days)`).
3. **Office bearers sign in with a code by SMS only.** Someone who takes over a phone number (a SIM swap) could approve spending. Before production: a second step for approvals above an amount (a PIN or an authenticator app), and an alert to the other office bearers when someone signs in on a new device.
4. **Breach runbook and alerts.** Azure Monitor alerts (failed sign-in spikes, database errors, Key Vault access) and the runbook with the notices to the Data Protection Board (within 72 hours) and to residents, and to CERT-In (within 6 hours). To be written with the lawyer.
5. **Rate limits.** 600 requests a minute per address overall, tighter on sign-in, and Front Door's own limit in production. Revisit with the penetration test's findings.
6. **Inline styles in the CSP.** Low risk; remove `'unsafe-inline'` for styles when the remaining style attributes move into the stylesheet.

## Not covered here

The Azure platform itself, physical security, and the people and process side (who holds the Azure owner role, how staff accounts are removed when someone leaves the company). The outside test covers the application and its hosting configuration.
