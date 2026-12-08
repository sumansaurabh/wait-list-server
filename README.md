# Waitroom — a centralized waitlist service

A small TypeScript service built with Hono, Cloudflare Workers, D1, Turnstile, and Cloudflare Access. The same Worker serves the public signup API and a responsive admin dashboard. Runtime dependencies: Hono and jose. No separate frontend deployment, containers, Redis, queues, or external database.

**Deployment status:** implementation and local checks are available in this repository. The initial deployment attempt could not provision resources because `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` were absent from the agent process. No live URL or resource IDs have been created by that attempt. A successful deployment prints them and records them in `.deploy/resources.json`.

## What it does

- Projects have permanent unique slugs, names, descriptions, exact allowed origins, JSON metadata, and active/archived status. There is no application-imposed project count limit.
- Subscribers contain project, normalized email, optional name, metadata, signup source, browser origin, and UTC creation time. A database constraint prevents duplicate emails within a project.
- The dashboard provides totals, project selection, search by name/email, source and date filters, pagination, details, permanent deletion, project configuration, and frontend integration snippets.
- CSV and JSON exports respect the selected project and filters. The dashboard fetches all export pages into one file. CSV cells are quoted and spreadsheet formulas are neutralized.
- Admin HTML, JavaScript, CSS, and APIs all require a validated Cloudflare Access JWT. Public endpoints never list subscribers.

## Architecture

```text
Product frontend ── Turnstile challenge ── Cloudflare
       │
       └── POST /v1/waitlist/:project ── Worker ── D1
                                          │
Admin browser ── Cloudflare Access ─────────┘
                 /admin/*                 JWT verified in Worker
```

The public API uses no private frontend API key. An allowed browser origin, fresh Turnstile token, matching challenge hostname/action, and available rate-limit budget are required. CORS is a browser boundary; Turnstile and server-side limits provide abuse protection against clients that forge an Origin header.

One shared Turnstile widget keeps operations simple. Each project uses action `waitlist-<slug>`; the verifier compares the returned hostname to the exact request Origin hostname and checks the action. The admin dashboard warns about origins outside the configured widget hostnames. Adding an origin in the dashboard does **not** grant it Turnstile coverage: add that hostname with the deployment variable described below.

## Prerequisites and permissions

Use Node.js **22.12+** and npm. The deployment requires exported credentials:

```zsh
export CLOUDFLARE_ACCOUNT_ID="your-32-character-account-id"
read -s "CLOUDFLARE_API_TOKEN?Cloudflare API token: "
echo
export CLOUDFLARE_API_TOKEN
export ADMIN_EMAILS="you@example.com"
export TURNSTILE_HOSTNAMES="example.com,app.example.net"
```

Variables exported in a separate terminal are not automatically inherited by an already-running desktop app. Either launch the app from that shell, or create a **local, gitignored** `.env` from `.env.example` and run:

```sh
node --env-file=.env scripts/deploy.mjs
```

Never paste the API token into a chat, commit it, put it in a frontend bundle, or pass it on the command line. `.env`, `.dev.vars`, `.deploy`, backups, logs, and build output are gitignored. `.env.example` contains placeholders only. Wrangler authentication uses environment variables; interactive OAuth login is not used by this deployment script.

Scope a custom API token to the intended account with these permissions (Cloudflare may show Edit or Write labels):

| Permission | Purpose |
| --- | --- |
| Account → Workers Scripts → Edit | Publish the Worker, bindings, secrets, and cron; discover the existing workers.dev subdomain |
| Account → D1 → Edit | Create the service database, migrate, query, export, restore |
| Account → Turnstile → Edit | Create/read/update only the service widget |
| Account → Access: Apps and Policies → Edit | Create the service Access app and exact-email policy |
| Account → Access: Organizations, Identity Providers, and Groups → Edit | Discover the team and OTP provider; create them if absent |
| Account → Billing → Read | Verify that Workers/Zero Trust subscriptions are Free before provisioning |

Newer token interfaces expose granular Access Apps, Policies, Organizations, and Identity Providers permissions instead of the combined groups. Grant the corresponding reads and writes. Billing **Write is not needed**. No subscription purchase or upgrade endpoint is called.

Initialize the account's free `workers.dev` subdomain in **Workers & Pages → Overview** if it does not exist. The script leaves that account-wide setting unchanged. If there is no Zero Trust organization, set `ACCESS_TEAM_NAME` to an available team slug; the script attempts to create it. If Cloudflare requires subscription onboarding or billing details, complete **Zero Trust Free** onboarding in the dashboard, then rerun. The script does not accept billing terms or select a paid subscription.

## Deploy

```sh
npm ci
npm run deploy
```

The script performs these steps:

1. Require credentials and validate the source, tests, and bundle locally.
2. Read subscriptions, Workers, D1 databases, Turnstile widgets, and the workers.dev subdomain. Stop if a relevant plan cannot be identified as Free, or a required permission is missing.
3. Record a unique installation ID and resource names locally. Refuse an existing Worker without this installation's ownership binding.
4. Configure an Access application protecting **only `/admin` and descendants** on all service hostnames, with an exact email allowlist and one-time PIN login. The public `/v1/*` and `/health` paths remain reachable.
5. Create/reuse the service database and widget. Save resource IDs immediately. Apply pending D1 migrations without deleting data. Subsequent deployments save a SQL backup before migrations.
6. Deploy the Worker, upload Turnstile and IP-hashing secrets, and disable preview URLs and Worker request observability logs.
7. Verify health, OpenAPI, Access redirects for admin pages/assets/APIs, project-specific CORS, rejected origins, and invalid CAPTCHA rejection. Temporary smoke-test project data is deleted in a `finally` block.

The output includes:

```text
API:   https://central-waitlist.<your-subdomain>.workers.dev/v1/waitlist/:project
Admin: https://central-waitlist.<your-subdomain>.workers.dev/admin/
```

These are URL templates until a deployment succeeds. The exact Worker name, database UUID, public Turnstile site key, Access application/policy IDs, and URLs are saved in `.deploy/resources.json`. Secrets are excluded from that state. A transient permissions-restricted secret upload file is removed after deployment, including on ordinary failures. Following a process kill, remove any leftover `.deploy/secrets.json` before sharing local files.

**Keep a private copy of `.deploy/resources.json`.** It is the installation's ownership record. The script can recover a create interrupted before the returned ID was saved, using the recorded unique resource name. Losing the entire ownership record intentionally stops automatic adoption of an existing Worker. An interruption leaves existing provisioned resources intact; rerun from the same checkout. Concurrent deploys are prevented by a local lock. Remove `.deploy/deploy.lock` only after verifying its recorded PID is no longer running. Separate computers must coordinate deployments; a local lock does not span hosts.

Once deployed, visit the admin URL, sign in with an allowlisted email, create a project, and use **Integration** to copy its endpoint and complete HTML form. Archiving a project stops signups and keeps subscriber history. Reactivating reopens it. Slugs are immutable so existing frontend URLs stay predictable.

### Deployment options

| Variable | Default / behavior |
| --- | --- |
| `WORKER_NAME` | `central-waitlist`; choose once per installation |
| `ADMIN_EMAILS` | Required initially; comma-separated exact emails, maximum 10; retained in state on reruns |
| `TURNSTILE_HOSTNAMES` | Comma-separated frontend DNS hostnames; merged with the service widget's current hostnames without removing any; absent initially uses the Worker hostname as a bootstrap placeholder |
| `ACCESS_TEAM_NAME` | Needed only if creating a new Zero Trust organization |
| `CUSTOM_DOMAIN` | Optional unused hostname, e.g. `waitlist.example.com` |
| `CUSTOM_DOMAIN_ZONE_ID` | Required with custom domain; zone must already be active in the account |
| `ACCESS_MANUAL=1` | Use a manually configured Access application without modifying Access resources |
| `ACCESS_TEAM_DOMAIN` | In manual mode, `https://your-team.cloudflareaccess.com` |
| `ACCESS_AUD` | In manual mode, the existing application's AUD tag |
| `ACCESS_APPLICATION_ID` | Optional identifier to record for the manually managed app |

Custom domains additionally require **Zone → Workers Routes → Edit**, **Zone → Zone → Read**, and **Zone → DNS → Read** on the selected zone. Existing DNS/custom-hostname ownership conflicts abort rather than overwrite resources. A domain purchase is never attempted. The workers.dev URL stays enabled, and the same Access application protects `/admin` on both hosts. A certificate/DNS propagation delay can temporarily fail live verification; rerun `npm run verify` when propagation finishes.

If Access write permission is unavailable, manually create a self-hosted app whose public destinations are `<worker-host>/admin` and, if used, `<custom-host>/admin`. Configure an Allow policy for your exact admin email(s) and an existing login provider. Set manual-mode variables above before deployment. The smoke checks require Access login redirects on every admin path and hostname. The Worker also verifies JWTs independently and fails closed if auth configuration is absent. Do not protect the entire Worker with Access: that would also block public signups.

To add a new frontend host later:

```sh
export TURNSTILE_HOSTNAMES="new-product.example.org"
npm run deploy
```

Then add its exact HTTPS origin in that project's dashboard settings. Hostnames configured on a Turnstile widget cover their subdomains; project CORS and the returned challenge hostname are still checked exactly. The script never removes widget hostnames automatically. Turnstile allows at most 10 configured hostnames on a free widget; choose parent domains where appropriate or deliberately edit only this service's widget.

## Frontend integration

The dashboard generates a complete form with challenge lifecycle handling, disabled submit buttons, accessible status text, and token reset after every attempt. The essential request is:

```ts
// The widget must use data-action="waitlist-my-product" (or action in render()).
const response = await fetch(
  'https://central-waitlist.YOUR-SUBDOMAIN.workers.dev/v1/waitlist/my-product',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'person@example.com',
      name: 'Person',                    // optional
      metadata: { campaign: 'launch' },  // optional JSON object
      source: '/landing',                // optional, <= 200 characters
      turnstile_token: tokenFromWidget   // mandatory; obtain a new token per attempt
    })
  }
);
const result = await response.json();
if (!response.ok) throw new Error(result.error);
// New registrations and duplicate emails both return this same response.
console.log(result.message);
```

Load the official script `https://challenges.cloudflare.com/turnstile/v0/api.js` on your frontend, using the **public** site key from the dashboard and action `waitlist-<project-slug>`. Allow the Cloudflare challenge domain in your frontend's CSP according to [Cloudflare's CSP guidance](https://developers.cloudflare.com/turnstile/reference/content-security-policy/). The Worker supplies CORS headers for configured origins; browsers send the Origin header automatically. Do not use `credentials: 'include'`. A curl request with a made-up token should fail; the intended client is a real frontend with a browser challenge.

`200` always returns:

```json
{"success":true,"message":"You’re on the list. Thank you for your interest!"}
```

Errors use `{"error":"…"}`. Relevant codes: `400` invalid input/challenge, `403` unauthorized origin, `404` missing/archived project, `413` oversized body, `415` wrong content type, `429` rate limit (with `Retry-After`), `503` unavailable dependency or missing configuration. Errors on an authorized origin include its CORS header. No public success response contains an email, subscriber ID, timestamp, or indication of whether an address already existed.

See [openapi.json](openapi.json) for the complete API, also served at `/openapi.json`. To update the generated specification, edit `scripts/openapi.mjs` and run `node scripts/openapi.mjs`.

### Admin exports and automation

Admin APIs live under `/admin/api`. Browser requests go through Access, and the Worker checks the forwarded `Cf-Access-Jwt-Assertion` header. Mutations require `Origin` equal to the service origin and `X-Admin-Request: 1`. Service-token-only JWTs without an allowlisted human email are intentionally rejected. No separate admin API password is supported.

Subscriber list/export filters: `project`, `q` (literal name/email substring), `source`, `from`, `until`, and opaque `cursor`. Lists default to 50 rows; export pages default to 500; maximum 500. Date values use UTC ISO timestamps. Exports return an array for JSON or a CSV file. Follow `X-Next-Cursor` using `cursor` and retain `X-Export-Until` as `until` until the cursor header is absent. The dashboard does this automatically.

The timestamp bound and keyset cursor keep newly arriving signups out of an in-progress export. This is **not** a database snapshot: concurrent deletes can remove rows during an export. For a consistent database backup, use the D1 export script. Browser downloads assemble the complete file in memory; very large datasets should be exported page by page using an authenticated client or via a SQL backup. Name/email substring searches can scan matching project rows; narrow by project for larger datasets.

## Security and data handling

- JSON is read with a streaming **16 KiB byte limit**, including requests without Content-Length. Unknown fields, malformed UTF-8/JSON, invalid email addresses, oversized strings, unsupported origins, and excessively large/deep metadata are rejected.
- Email normalization trims whitespace and lowercases the address. It preserves provider-specific dots and `+tags`. ASCII addresses up to 254 characters are supported; internationalized addresses are rejected. A unique `(project,email)` constraint makes deduplication safe under concurrency. Duplicate requests do not overwrite existing subscriber fields.
- Every accepted signup requires a successful server-side Siteverify request, matching hostname/action, and a previously unused SHA-256 token digest in D1. Network failures fail closed. Digests expire after 10 minutes. Turnstile tokens themselves are never persisted.
- Fixed-window limits: **30 attempts per IP per 10 minutes**, **10 attempts per IP+project per 10 minutes**, and **1000 attempts per project per minute**. Atomic D1 UPSERTs coordinate across Worker locations. Limits include invalid payload/challenge attempts from allowed origins. Requests rejected by an earlier limit do not update later counters. Fixed windows permit bursts across boundaries and shared-NAT users share a budget.
- IPs are HMAC-SHA-256 hashed using a Worker secret; raw IPs are not stored. Only Cloudflare's trusted `CF-Connecting-IP` header is used. Turnstile receives the raw IP for verification. A cron runs every 10 minutes to remove up to 5000 expired rate rows and token digests per table per run.
- SQL uses bound parameters. Dynamic update columns come from an explicit allowlist. SQL LIKE wildcards are escaped. Insert/delete triggers maintain signup counts transactionally.
- Admin JWT verification checks RS256 signature, fixed trusted issuer, app audience, expiration, issued-at, subject, and an allowlisted email. JWKS keys are cached and refresh on rotation. Headers claiming an email without a valid JWT do not authenticate a request.
- Admin mutations have same-origin and custom-header CSRF checks. Subscriber/project text is rendered with DOM text APIs. CSV formula injection is neutralized, and a strict dashboard CSP disallows inline scripts and third-party assets.
- Responses use `no-store`, nosniff, frame restrictions, referrer and permissions policies. Application code logs no subscriber emails, IPs, tokens, secrets, bodies, or SQL failures. Worker request observability is disabled; Cloudflare's own security/billing/Access systems retain data according to your account settings.
- There is no email verification or outbound mail service. A Turnstile challenge demonstrates browser activity, not ownership of an email address. Add the appropriate consent/privacy notice to each product frontend and delete data according to your own retention policy. No automatic subscriber retention/deletion is configured.

## Local development and tests

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:8787/admin/`. This command applies local migrations and starts the separate `src/dev.ts` entry using `wrangler.dev.json`, bound to loopback only. It provides local admin access to a separate local D1 database, rejects remote hostnames and cross-site browser requests, and displays a local-development banner. No Cloudflare credentials are needed to manage local projects. Public signups still require valid Turnstile configuration; they are not bypassed locally. Local projects are not automatically copied to production.

The production configuration still uses `src/index.ts`, which requires Cloudflare Access JWTs on every admin route. Use `npm run dev:production` and a `.dev.vars` file based on `.dev.vars.example` when testing that authentication flow. Never publish `wrangler.dev.json`. Browser tests use synthetic data; Worker integration tests exercise actual D1 and signed test JWTs with mocked Cloudflare verification/JWKS network calls. Real Turnstile test keys are not installed in production.

```sh
npm run check                # TypeScript, Worker/D1 tests, provisioning tests, bundle
npx playwright install chromium
npm run test:browser         # desktop + mobile dashboard interactions
npm run verify              # live checks, requires a successful deployment + credentials
```

To use an already-installed Chrome for browser tests, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its binary path. `.github/workflows/check.yml` runs local source/tests/bundle validation and a production-dependency audit without cloud credentials. Browser tests can be run separately; they do not contact Cloudflare.

Tests cover validation, email normalization, origin restrictions and preflights, matching CAPTCHA hostname/action, upstream failures, token replay, concurrent signup deduplication, project isolation, global/project rate limits, JWT issuer/audience/expiry/email checks, CSRF, admin protection including assets, project lifecycle, subscriber search/deletion, export escaping/pagination, counter integrity, and cron cleanup. Deployment tests simulate reruns, interrupted creates, plan guards, resource collisions, widget limits, manual Access, and secret redaction. These simulations do not replace a live deployment check.

Live verification creates a uniquely named temporary project in this service's database, checks CORS and invalid CAPTCHA rejection, confirms no subscriber was stored, then deletes the temporary project and project-specific rate counters. A real successful production challenge requires a human browser on an allowed frontend. Optionally provide `ADMIN_ACCESS_JWT` in the environment to include an authenticated admin API smoke check; it is never logged or saved.

## Backup and restore

```sh
npm run backup
npm run restore -- /absolute/path/to/trusted-backup.sql
```

Backups contain all project/subscriber data and are **sensitive plaintext SQL**, saved under gitignored `backups/` with private filesystem permissions. Store an encrypted copy outside this computer for disaster recovery. The script does not provision paid storage or schedule cloud backup jobs. D1 also has free Time Travel recovery for the period listed below.

Restore always creates a **new D1 database**, imports the trusted SQL file, and checks foreign keys and SQLite integrity. It never overwrites or rebinds production automatically. The new database ID/name and source filename are recorded in `.deploy/last-restore.json` immediately, including if the import fails; inspect that isolated database before retrying. A restore uses a database slot and storage quota. Failed restore targets remain available for inspection; remove only the explicitly recorded restore database when you no longer need it.

Recovery cutover:

1. Save a current production backup and a copy of `.deploy/resources.json`. Temporarily archive active projects if you need to prevent new writes during recovery.
2. Run restore; inspect subscriber data and check that project signup counts match `SELECT project, COUNT(*) FROM subscribers GROUP BY project`. Note the restored database name and UUID.
3. In `.deploy/resources.json`, replace **only** `database_name` and `database_id` with the restored name/UUID, preserving installation and other resource IDs.
4. Run `npm run deploy`; it generates the binding configuration from state, backs up the new target, applies any newer migrations, and deploys the Worker. Verify admin data and complete a browser signup. Reactivate projects if appropriate.
5. Keep the previous database and ownership-record copy until recovery is confirmed. To roll back, restore its name/UUID in state and redeploy. No database is automatically deleted.

Only restore SQL files you trust: imports execute SQL statements. You can use `wrangler d1 time-travel info DB --config .deploy/wrangler.json` to inspect Time Travel recovery options; deliberately review the restore timestamp before running any production Time Travel restore.

## Free-tier boundaries and operating cost

Documentation checked **8 December 2026**. Expected service cost is **$0/month on Cloudflare Free while account-wide limits are respected**. The deployment does not enable paid products. Existing paid/unknown Workers or Zero Trust subscriptions stop automatic deployment to avoid incidental usage charges. No cost guarantee can be made without checking the actual account; the deployment script performs that check with Billing Read.

| Service | Relevant free allowance / limit |
| --- | --- |
| Workers | 100,000 requests/day; 10 ms CPU/request; 128 MB memory; 50 subrequests per invocation |
| D1 | 5 million rows read/day; 100,000 rows written/day; 10 databases/account; 500 MB/database; 5 GB total storage/account |
| D1 recovery | 7 days of Time Travel on Free |
| Turnstile | 20 widgets/account; 10 configured hostnames/widget; unlimited challenges |
| Access | Free for up to 50 users; this service limits its admin allowlist to 10 |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/), [Cloudflare Zero Trust](https://www.cloudflare.com/zero-trust/products/access/).

Free daily quotas apply to the **whole account**, not just this service. One signup attempt reads project configuration and can update three rate counters; accepted challenges add a token digest and an indexed subscriber row, plus a project counter update on a new registration. Index maintenance and cleanup also consume D1 writes. Consequently, 100,000 D1 rows written/day does **not** mean 100,000 free signups/day. The single database's 500 MB cap, including indexes, is usually the storage boundary. Project count has no arbitrary software limit, but origins/widgets, CPU, reads/writes, and storage are finite.

On Free, exceeding request or database quotas causes failed requests until the quota resets or storage is freed; it does not trigger an automatic upgrade. Abuse can consume free quotas and affect availability even when application rate limits reject traffic. If your account later upgrades independently, revisit billing limits before continuing to use this deployment. An existing domain can be attached without buying anything through this project; domain registration/renewal costs are external to the service.

Additional references: [Turnstile server validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), [Turnstile widget API](https://developers.cloudflare.com/turnstile/get-started/widget-management/api/), [Access on Workers and path protection](https://developers.cloudflare.com/workers/configuration/cloudflare-access/), [Access JWT verification](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), [Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/), [one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/), [Zero Trust onboarding](https://developers.cloudflare.com/learning-paths/secure-internet-traffic/initial-setup/create-zero-trust-org/), [subscription API permissions](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get/).
