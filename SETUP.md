# Setup guide

This guide deploys Waitroom to a free `workers.dev` address, protects the admin dashboard, and connects one product frontend. Run all commands from the repository root. A custom domain is optional.

## 1. Install and check the project

You need Git, Node.js **22.12 or later**, and npm.

```sh
git clone https://github.com/sumansaurabh/wait-list-server.git
cd wait-list-server
npm ci
npm run check
```

Expected result: TypeScript, tests, and the Worker bundle all pass. This step does not create cloud resources.

To try the dashboard before deploying, run `npm run dev` and open `http://127.0.0.1:8787/admin/`. Local data stays on this computer. You can leave that server running in another terminal.

## 2. Prepare your Cloudflare account

In the [Cloudflare dashboard](https://dash.cloudflare.com/):

1. Copy the **Account ID** for the account that will own this service. It is a 32-character identifier.
2. Open **Workers & Pages** and initialize a `workers.dev` subdomain if the account does not already have one.
3. Open **Zero Trust** and finish onboarding with the **Free** plan. Choose a team name and complete any required account or payment-details steps. The deployment does not complete billing onboarding for you.
4. Confirm that Workers uses the Free plan. The script stops on paid or unrecognized Workers/Zero Trust subscriptions.

You do not need to create a D1 database, Turnstile widget, or Access application by hand. The script creates those in step 5. If you already use Zero Trust, keep the existing team; the script discovers it.

See [Cloudflare's Zero Trust onboarding guide](https://developers.cloudflare.com/cloudflare-one/setup/) if the account is new. Advanced users can instead let the script attempt team creation with `ACCESS_TEAM_NAME`; any required dashboard onboarding must still be completed.

## 3. Create an API token

Open [API Tokens](https://dash.cloudflare.com/profile/api-tokens), create a **Custom token**, and grant these account permissions. Scope its account resources to the single account from step 2.

| Account permission | Level | Why it is needed |
| --- | --- | --- |
| Workers Scripts | Edit | Deploy the Worker, secrets, and schedule; read its subdomain |
| D1 | Edit | Create, migrate, verify, and back up the database |
| Turnstile | Edit | Create and configure this service's widget |
| Access: Apps and Policies | Edit | Protect the admin routes and allow the selected emails |
| Access: Organizations, Identity Providers, and Groups | Edit | Read the team and configure one-time email-code login |
| Billing | Read | Check the account's plan before creating resources |

Cloudflare may label Edit as Write or split Access into separate Apps, Policies, Organizations, and Identity Providers permissions. Grant the corresponding permissions. Billing Write is not required.

Copy the token into a password manager or directly into the local `.env` file below. Do not put it in source code, a frontend, a command argument, or a chat message. [Cloudflare's token guide](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) explains the account resource selector.

## 4. Set the deployment variables

Create `.env` if it does not already exist. This command preserves an existing file:

```sh
test -f .env || cp .env.example .env
chmod 600 .env
```

Open `.env` in your editor and set these values:

```dotenv
CLOUDFLARE_ACCOUNT_ID=your-32-character-account-id
CLOUDFLARE_API_TOKEN=your-api-token
ADMIN_EMAILS=you@example.com
TURNSTILE_HOSTNAMES=example.com,app.example.net
```

| Variable | Value to enter |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The Account ID copied in step 2 |
| `CLOUDFLARE_API_TOKEN` | The token created in step 3 |
| `ADMIN_EMAILS` | The exact emails allowed into admin; comma-separated, maximum 10 |
| `TURNSTILE_HOSTNAMES` | The frontend DNS names where signup forms will run; no protocol, port, path, or wildcard |

Replace every example value. `example.com` is not your domain. Set `WORKER_NAME` now if you want a name other than `central-waitlist`; an existing installation cannot be renamed through this script.

`.env` is gitignored. `.dev.vars` is for local Worker runtime secrets, not deployment credentials. The commands in this guide use `node --env-file=.env` explicitly; the plain `npm run deploy`, `verify`, `backup`, and `restore` commands require those variables to have been exported in the calling shell.

## 5. Deploy

```sh
node --env-file=.env scripts/deploy.mjs
```

The script runs the local checks, verifies the account plan, provisions the service resources, applies migrations, deploys the Worker, and uploads its secrets. It configures Access before publishing the dashboard.

A successful run prints `api_url`, `admin_url`, the Worker name, and D1/Turnstile/Access resource IDs. With the default Worker name, the URLs have this form:

- API: `https://central-waitlist.YOUR-SUBDOMAIN.workers.dev/v1/waitlist/:project`
- Admin: `https://central-waitlist.YOUR-SUBDOMAIN.workers.dev/admin/`

Use the URLs printed by your run. The values above are templates.

The script checks public health, API documentation, admin login redirects, allowed/disallowed origins, and invalid CAPTCHA rejection. It briefly creates a temporary verification project and removes it afterward. It does not complete a successful human Turnstile challenge; that is step 7.

Keep a private backup of `.deploy/resources.json`. This file records which resources belong to the installation and is needed for safe reruns. Do not delete `.deploy` to fix a failed deployment, and do not deploy `wrangler.json` directly: its database ID is a placeholder. Rerun the command above from the same checkout after fixing an error.

## 6. Create your first project

1. Open the printed admin URL. Cloudflare Access should show a sign-in page.
2. Enter an email listed in `ADMIN_EMAILS`, then enter the emailed one-time code.
3. Select **New project**. Enter a name, a permanent slug such as `my-product`, and the frontend's allowed origin.
4. Save the project and open **Integration**.

The origin and Turnstile hostname are different settings:

| Setting | Example | Where it is configured |
| --- | --- | --- |
| Turnstile hostname | `app.example.com` | `TURNSTILE_HOSTNAMES` in `.env`, then rerun deployment |
| Project allowed origin | `https://app.example.com` | Project settings in the dashboard |

Origins must match exactly, including a non-default port if used. Do not include a path or trailing slash. HTTPS is required except for HTTP loopback origins used in development.

The Integration panel shows any missing Turnstile hostname coverage. Adding an origin in project settings does not update the Turnstile widget. A free widget allows 10 configured hostnames; a parent hostname also covers its subdomains, while project origins remain exact.

## 7. Connect and verify the frontend

1. In **Integration**, copy the generated form into a page on the allowed frontend origin.
2. If the frontend uses a Content Security Policy, follow [Turnstile's CSP instructions](https://developers.cloudflare.com/turnstile/reference/content-security-policy/).
3. Load that page in a browser, complete the challenge if shown, and submit an email.
4. Confirm that a subscriber appears under the correct project in the dashboard.
5. Submit the same email with a fresh challenge token. The form should show the same success message and the subscriber count should stay unchanged.
6. Open the admin URL in a private browser window. It should require Cloudflare Access sign-in before showing data.

Use the public site key from the generated form. Never use the Turnstile secret key in a frontend. The form's action must be `waitlist-<project-slug>`; the generated snippet sets it for you.

To repeat the automated deployment checks:

```sh
node --env-file=.env scripts/verify.mjs
```

## Optional configuration

### Custom domain

Add an unused hostname and its existing Cloudflare zone ID to `.env`:

```dotenv
CUSTOM_DOMAIN=waitlist.example.com
CUSTOM_DOMAIN_ZONE_ID=your-zone-id
```

Add **Zone → Workers Routes → Edit**, **Zone → Zone → Read**, and **Zone → DNS → Read** to the token for that zone, then rerun deployment. The script refuses conflicting DNS/Worker ownership. Both the custom domain and `workers.dev` address stay enabled, and Access protects `/admin` on both. Wait for DNS/certificate propagation before retrying a failed verification.

### Manually managed Cloudflare Access

Use this only if you will create the Access application yourself. First determine the Worker hostname from `WORKER_NAME` (default `central-waitlist`) and the account's `workers.dev` subdomain. Create a self-hosted Access application with a destination of `<worker-host>/admin`. Include `<custom-host>/admin` if using a custom domain. Allow only your admin emails and configure a login provider. Do not protect the entire hostname, because that would also block signup requests.

Set these variables in `.env`:

```dotenv
ACCESS_MANUAL=1
ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
ACCESS_AUD=the-access-application-aud-tag
# Optional, for the deployment record:
# ACCESS_APPLICATION_ID=the-access-application-id
```

Keep these variables on every later deployment. Manual mode does not update the Access policy, so keep its allowed emails in sync with `ADMIN_EMAILS` yourself. The Access write permissions in step 3 are unnecessary in this mode; the other four account permissions are still required. The Worker verifies the JWT independently.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Missing credentials | Fill `.env` and use the exact `node --env-file=.env ...` command. Existing exported variables take precedence over that file. |
| Cloudflare returns 403 | Add the permission named in the error and check that the token covers the selected account. |
| No workers.dev subdomain | Initialize it in Workers & Pages, then rerun deployment. |
| Zero Trust setup fails | Finish Zero Trust Free onboarding in the dashboard, then rerun. |
| Worker name collision | Choose an unused `WORKER_NAME` before the first deployment. If state was already recorded, retain it and use a separate checkout for a different installation. |
| Plan check fails | Verify Workers and Zero Trust plan status and Billing Read permission. The script does not override this guard. |
| Admin does not open | Check `ADMIN_EMAILS`, the Access policy, and the application destinations. Missing auth settings intentionally block access. |
| Signup fails verification | Check hostname coverage, exact project origin, and `waitlist-<slug>` action. Obtain a fresh token after each attempt. |
| Deployment lock remains after a crash | Read the PID in `.deploy/deploy.lock`. Remove only that lock after confirming its process has stopped. |

For updates, exports, and database recovery, see [OPERATIONS.md](OPERATIONS.md).
