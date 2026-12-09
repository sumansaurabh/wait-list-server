# Operations

These commands assume you completed [SETUP.md](SETUP.md), kept `.env`, and still have the installation's `.deploy/resources.json`. Run them from the repository root. The command entry points load `.env` automatically; exported variables take precedence.

## Update the service

```sh
git pull --ff-only
npm ci
npm run deploy
```

Use the same checkout or securely copy its deployment state when moving machines. The script reuses its resources, backs up an existing installation before migrations, and applies only pending migrations. It does not remove subscriber data or automatically adopt an unrelated Worker. Coordinate deployments across computers; the deployment lock is local to one checkout.

To add a frontend hostname, add it to `TURNSTILE_HOSTNAMES` in `.env`, rerun deployment, and add the exact origin in that project's dashboard settings. Widget hostnames are merged on reruns; existing hostnames are not removed automatically.

To change admin access, edit `ADMIN_EMAILS` and redeploy. In manual Access mode, update the Access policy yourself as well. Keep the original account and Worker name for an existing installation.

## Export subscribers

Use **Export** in the dashboard. It includes the current project and search filters and downloads CSV or JSON. CSV cells are quoted and formulas are neutralized for spreadsheet use.

For API clients, call `/admin/api/subscribers/export` with `format=csv` or `format=json`. Each page contains at most 500 rows. Follow `X-Next-Cursor` as the next request's `cursor` and retain `X-Export-Until` as `until`. Repeat until the cursor header is absent. The [OpenAPI specification](openapi.json) lists all filters and admin authentication headers.

Exports use a timestamp upper bound, not a transactional snapshot. Concurrent deletions can affect the output. The dashboard assembles the file in browser memory; use page-by-page API downloads or a SQL backup for large datasets.

For agent queries of recent signups, use the read-only [MCP and connector APIs](MCP.md). Connector token metadata is included in database backups; restored tokens retain their original expiry and digest. Revoke affected tokens after a restore if their previous revocation is absent from the recovered snapshot.

## Signup email alerts

Ask your agent to enable email alerts for your chosen recipient. Cloudflare Email Sending can send free to a verified destination address. It also requires an onboarded sender domain; use a dedicated sending subdomain to keep its DNS separate from existing mail. The agent navigates onboarding and requests any necessary final DNS authorization. The recipient clicks Cloudflare's verification link. No paid plan is required for verified recipients. [Cloudflare email pricing](https://developers.cloudflare.com/email-service/platform/pricing/).

Once those are ready, the agent saves these optional values privately in `.env` and deploys:

```dotenv
NOTIFY_EMAIL_TO=owner@example.com
NOTIFY_EMAIL_FROM=waitlist@notify.example.com
```

The deployer creates a `SIGNUP_EMAIL` binding restricted to that exact recipient. It does not onboard domains, replace DNS records, or verify mailboxes automatically. Leave both values unset to disable alerts. In the dashboard, use **Email alerts → Send test email** to check provider acceptance; confirm inbox delivery yourself.

New subscribers and their notification jobs are committed together. Duplicate registrations do not enqueue another notification. Delivery runs in the background after signup, and the existing ten-minute cron retries pending jobs with backoff. Sending failures do not change the successful signup response. After eight failed attempts, a job is marked failed; the dashboard shows pending/failed counts. Ask your agent to investigate verification/domain status and retry failed jobs after fixing the cause.

Notifications contain project, email, optional name, signup source, and creation time. Subscriber metadata is not included. A deleted subscriber's queued job is removed too. Completed delivery records expire after seven days; failed jobs remain for investigation. Disabling alerts pauses pending jobs. Delivery is at least once: a crash after the provider accepts an email but before D1 records success can cause a retry duplicate. Restoring an older backup can also replay pending deliveries, so review the notification queue before recovery cutover.

## Back up the database

```sh
npm run backup
```

The command writes a full SQL backup to `backups/` and prints the filename. D1 may briefly be unavailable during the export. Backups contain subscriber data as plaintext SQL; keep an encrypted copy somewhere private outside this computer. The script does not schedule offsite backups or provision storage.

Keep private copies of `.env`, `.deploy/resources.json`, and `.deploy/wrangler.json` with your recovery records. Never commit them. `.deploy/secrets.json` is a temporary secret-upload file; a hard process kill may leave it behind. Remove that leftover file before sharing local files.

## Restore into a new database

```sh
npm run restore -- /absolute/path/to/backup.sql
```

Use a trusted backup file. Restore creates a **new** D1 database, imports the SQL, and checks database integrity and foreign keys. It consumes a free database slot and storage. It does not change the production binding.

The target database ID and name are saved in `.deploy/last-restore.json`, including if the import later fails. Inspect a failed target before retrying; a retry creates another database. No recovery database is deleted automatically.

To switch production after a successful restore:

1. Plan a maintenance window and keep a current production backup and a copy of `.deploy/resources.json`. Pause signup traffic during cutover; the script does not pause it for you.
2. Confirm the restored data is correct. Check subscriber counts against each project's `signup_count`.
3. Replace only `database_name` and `database_id` in `.deploy/resources.json` with the restored target's name and ID.
4. Rerun deployment. It regenerates the binding configuration, backs up the target, and applies newer migrations.
5. Check the admin data and a real frontend signup before reopening traffic. Reconcile any writes made to the previous database during recovery.

Keep the previous database until recovery is confirmed. To switch back, restore its name and ID in state and redeploy. D1 also provides [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) for seven days on Free; review the target timestamp before restoring production.

## Data and security limits

| Item | Behavior |
| --- | --- |
| JSON request body | Maximum 16 KiB, enforced while reading the stream |
| Email | Trimmed and lowercased; ASCII only, up to 254 characters; provider dots and `+tags` preserved |
| Deduplication | Unique email per project; duplicates do not overwrite stored details |
| Metadata | JSON object, at most 4096 bytes, depth 5, up to 50 entries per object/array |
| Project slug | 1–48 lowercase letters, digits, or hyphens; must start and end with a letter or digit; immutable |
| Rate limits | 30 attempts/IP/10 minutes, 10 attempts/IP+project/10 minutes, 1000 attempts/project/minute |
| CAPTCHA reuse | Verified tokens are stored only as digests and cannot be reused; cleanup runs every 10 minutes |
| Subscriber retention | No automatic deletion; admins can permanently delete subscribers |

Limits use fixed windows, so bursts can cross a window boundary. IPs behind a shared NAT share a limit. Raw IPs are not stored; the verifier sends the request IP to Turnstile and the rate limiter stores an HMAC digest. Rate counters, indexes, token digests, and cleanup also consume D1 writes.

Turnstile checks browser activity, not ownership of the submitted email address. Waitroom sends no confirmation email. Add the consent and privacy notice your product needs. Subscriber/project text is rendered as text, SQL values are parameterized, and admin mutations require same-origin CSRF checks.

The application avoids logging subscriber data or secrets, and Worker request observability is disabled. Cloudflare's own Access/security systems follow the account's retention settings. Free account quotas can still be exhausted by traffic; application limits do not guarantee availability under attack.

## Checks and API maintenance

```sh
npm run check
npm run verify
```

The live verifier checks authentication redirects, CORS, and rejected CAPTCHA requests using a temporary project. Complete a browser signup separately to test a successful challenge. You can supply `ADMIN_ACCESS_JWT` as an environment variable for an additional authenticated admin API check; the verifier does not save it.

For browser tests, run `npx playwright install chromium` once, then `npm run test:browser`. To use an installed Chrome, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable path. To change API documentation, edit `scripts/openapi.mjs` and regenerate `openapi.json` with `node scripts/openapi.mjs`.
