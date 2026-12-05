# Restore drill

A backup is only worth something if it can be brought back. The drill restores the pilot's database from Azure's backups onto a temporary server, checks the copy, and deletes the temporary server.

## How it runs

`.github/workflows/restore-drill.yml`, on the 4th of each month at 03:07 India time, when started by hand (Actions, Restore drill, Run workflow), and once after any change to the drill itself:

1. Restores the live server as it was 20 minutes earlier onto a new server, `psql-pragati-drill-<time>`, in the same private network (Azure's point-in-time restore; the pilot keeps 7 days, production 35).
2. Runs `scripts/restore-check.ts` once inside that network, as a one-off run of the database job with the job's own secrets. The check reads both databases and writes to neither:
   - the same migrations as live;
   - every community table still has row-level security switched on and forced (the one deliberate exception, `tenant_domains`, as in `test/isolation.test.ts`);
   - the audit trail matches live, community by community, up to the restore point, and nothing from after it;
   - each community's people, homes, jobs, journals, approvals and files written before the restore point are all there;
   - the app's own login works on the copy, sees nothing with no community chosen, and sees one community's people once it is chosen.
3. Deletes every `-drill-` server in the resource group, whether the check passed or not.

"Before the restore point" goes by the database's own transaction ids, not by dates in the rows: the copy's newest row marks the point, and every live row with an older id must be in the copy. Dates mislead here, because the demo seed writes rows dated days back and a deploy can add a migration after the restore point; the first drill failed on exactly that.

The run's log ends with how long the restore took and the check's result. Cost: one Burstable B1ms server for under an hour, a few rupees.

## Reading the result

- **Passed**: the backups work, and the restore time is the recovery time to quote (usually 10 to 25 minutes for the pilot's size).
- **Failed at the restore step**: Azure could not restore (quota, region capacity, or the identity's rights). Nothing was created, or the clean-up step removed it.
- **Failed at the check**: the log lists each check as PASS or FAIL with the detail. A FAIL on the audit trail or the records means the restored copy is not the database as it was; raise it before any real community goes live.

## By hand, for production

The same steps work for a production installation with its own resource group and job names (`RG` and `JOB` at the top of the workflow). For a real recovery rather than a drill, restore to a new server, run the check against it, then point the app's `DATABASE_URL_*` secrets at the new server and run the database job once to make sure the service logins are in place.

## Record of drills

| Date | Restore time | Took | Result | Notes |
| --- | --- | --- | --- | --- |
| 5 Dec 2026 | 08:02 UTC | 8 min | Passed | Migrations as live at that point (15; the 16th applied after it), 76 community tables fenced, 100 audit events as live, 4 communities with 8,692 records, the app's login fenced. Temporary server deleted |
| 5 Dec 2026 | 07:42 UTC | 9 min | Restore worked; check failed | The check compared by dates and with migrations applied after the restore point (16 live, 15 in the copy; 3 seeded jobs dated 8 days back). The copy was right. Check changed to go by transaction ids |
