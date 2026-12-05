# Restore drill

A backup is only worth something if it can be brought back. The drill restores the pilot's database from Azure's backups onto a temporary server, checks the copy, and deletes the temporary server.

## How it runs

`.github/workflows/restore-drill.yml`, on the 4th of each month at 03:07 India time, when started by hand (Actions, Restore drill, Run workflow), and once after any change to the drill itself:

1. Restores the live server as it was 20 minutes earlier onto a new server, `psql-pragati-drill-<time>`, in the same private network (Azure's point-in-time restore; the pilot keeps 7 days, production 35).
2. Runs `scripts/restore-check.ts` once inside that network, as a one-off run of the database job with the job's own secrets. The check reads both databases and writes to neither:
   - the same migrations as live;
   - every community table still has row-level security switched on and forced (the one deliberate exception, `tenant_domains`, as in `test/isolation.test.ts`);
   - the audit trail matches live, community by community, up to the restore time, and nothing from after it;
   - each community's people, homes, jobs, journals, approvals and files up to the restore time are all there;
   - the app's own login works on the copy, sees nothing with no community chosen, and sees one community's people once it is chosen.
3. Deletes every `-drill-` server in the resource group, whether the check passed or not.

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
| (first run after this is merged) | | | | |
