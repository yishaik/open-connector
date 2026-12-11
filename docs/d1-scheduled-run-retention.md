# D1 scheduled run-log retention

This option is off by default. SQLite, PostgreSQL, and D1 deployments without the option retain their existing behavior. Do not turn it on without an hourly Cron Trigger.

1. Stage the Worker with the option off. Add the dedicated Cloudflare Worker Cron Trigger `11 * * * *` (minute 11 every hour, UTC), preserving all existing schedules. Check the Worker and environment before installing triggers. An unrelated scheduled invocation will not sweep run logs.
2. Set `OOMOL_CONNECT_D1_SCHEDULED_RUN_RETENTION=1` only for a Worker with that trigger configured. Keep the same `OOMOL_CONNECT_RUN_LIMIT` for writes and maintenance; the default is 5,000.
3. Verify the next scheduled invocation emits `scheduled D1 run retention completed`: it deletes at most 500 older rows in a single statement. Ordinary writes do not execute retention SQL. Audit writes, usage archiving, and request validation are unchanged. Compare measured rows read in D1 Query Insights; SQLite test counts do not measure Cloudflare billing.
4. Verify follow-up sweeps keep up with arrivals (the backlog can temporarily exceed the display limit) and alert on failed scheduled invocations or an unexpected absence of sweeps. Keep existing maintenance triggers. If the trigger is removed, turn the option off first; doing so restores inline retention, including its row-read cost.

No migration is required beyond the existing run-log retention index. The sweep uses one ordered pass per hour, with a stable timestamp/ID tie-break and a bounded delete. Repeated sweeps are safe. Roll out to a staging binding before enabling this option on a production database.
