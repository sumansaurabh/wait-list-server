# Waitroom

One waitlist service for all your products. Each frontend submits to the same API, using a project slug to keep signups separate.

Waitroom runs on a single Cloudflare Worker. D1 stores the data, Turnstile checks signup requests, and Cloudflare Access protects the admin dashboard. The dashboard is served by the same Worker; there is no separate frontend to deploy.

## What you can do

- Create projects with their own allowed origins and metadata.
- Collect email, name, metadata, signup source, and creation time.
- Search, filter, delete, and export subscribers as CSV or JSON.
- Archive projects without losing their subscribers.
- Copy a complete frontend signup form from the dashboard.

An email can join multiple projects, but only once per project. There is no application limit on project count; Cloudflare's storage and usage limits still apply.

## How it works

```mermaid
flowchart LR
    Frontend[Product frontend] -->|Signup with Turnstile token|Signup
    Admin[Admin browser] --> Access[Cloudflare Access]
    Access --> Dashboard
    subgraph Worker[One Cloudflare Worker]
        Signup[Public signup API]
        Dashboard[Admin dashboard and API]
    end
    Signup -->|Verify token|Turnstile[Cloudflare Turnstile]
    Signup --> Database[(D1 database)]
    Dashboard --> Database
```

| Route | Who can use it |
| --- | --- |
| `POST /v1/waitlist/:project` | Frontends with an allowed origin and a valid Turnstile token |
| `/admin` and everything below it | Admins signed in through Cloudflare Access |
| `/health`, `/openapi.json` | Anyone; these routes contain no subscriber data |

By default, admin sign-in uses a one-time email code. The deployment creates an Access policy for the exact emails in `ADMIN_EMAILS`. The Worker also checks the JWT signature, issuer, audience, expiry, and admin email. Missing or invalid authentication blocks admin access.

Public signups require server-side Turnstile verification with the expected hostname and project action. CORS is checked against the project's exact origins. IP and project rate limits reduce abuse. New and duplicate emails receive the same success response.

## Run locally

Install Node.js **22.12 or later**, then run:

```sh
git clone https://github.com/sumansaurabh/wait-list-server.git
cd wait-list-server
npm ci
npm run dev
```

Open [http://127.0.0.1:8787/admin/](http://127.0.0.1:8787/admin/).

This starts a local database and a development dashboard bound to your computer's loopback address. Local admin access skips sign-in. Production uses a separate entry point and requires Cloudflare Access. Local projects are not copied to production, and public signup testing still needs valid Turnstile configuration.

## Deploy to Cloudflare

Follow the [setup guide](SETUP.md). It covers account preparation, API token permissions, environment variables, deployment, and the first real signup.

The deployment script creates the service's resources, applies database migrations, configures admin authentication, and checks the deployed endpoints. It refuses conflicting Worker names and does not upgrade subscriptions. Use the same deployment state when updating an existing installation.

## Frontend integration

After deployment, create a project in the dashboard and open **Integration**. Copy the generated HTML form into your product frontend. It includes the public Turnstile site key, project action, request code, and token reset handling. No private API key goes into the frontend.

The request itself looks like this:

```ts
async function joinWaitlist(turnstileToken: string) {
  const response = await fetch(
    'https://central-waitlist.YOUR-SUBDOMAIN.workers.dev/v1/waitlist/my-product',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'person@example.com',
        name: 'Person',
        metadata: { campaign: 'launch' },
        source: '/landing',
        turnstile_token: turnstileToken
      })
    }
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
```

For this example, the project slug is `my-product` and the Turnstile action must be `waitlist-my-product`. Obtain a fresh token for each submission attempt. Only `email` and `turnstile_token` are required. See [openapi.json](openapi.json) for all fields, limits, and responses.

## Cost and limits

Expected cost is **$0/month on Cloudflare Free while the account stays within its limits**. The deployment stops if it finds a paid or unrecognized Workers or Zero Trust subscription. It never enables a paid plan.

| Service | Main free limits |
| --- | --- |
| Workers | 100,000 requests/day; 10 ms CPU per request |
| D1 | 5 million rows read/day; 100,000 rows written/day; 500 MB per database |
| Turnstile | 20 widgets/account; 10 configured hostnames/widget |

Workers and D1 daily allowances are shared across the account. One signup uses several database writes, so the D1 write allowance is not a signup allowance. Quota exhaustion can make the service unavailable. Waitroom shares one Turnstile widget across projects; unrelated frontend domains must fit that widget's hostname limit.

Limits checked on 8 December 2026: [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Turnstile](https://developers.cloudflare.com/turnstile/plans/).

## Development checks

```sh
npm run check                 # TypeScript, tests, and production bundle
npx playwright install chromium
npm run test:browser          # Desktop and mobile dashboard tests
```

Cloudflare network calls are mocked in the Worker tests. Browser tests use sample data. GitHub Actions runs `npm run check` and a production-dependency audit on pushes and pull requests. Live deployment checks still require a configured Cloudflare account.

## Documentation

- [Setup](SETUP.md): deploy the service and connect your first frontend.
- [Operations](OPERATIONS.md): updates, exports, backups, recovery, and data limits.
- [OpenAPI specification](openapi.json): public and admin API reference.

Keep credentials, deployment state, and backups out of Git. Their local paths are covered by `.gitignore`.
