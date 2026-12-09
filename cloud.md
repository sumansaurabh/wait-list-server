# Cloudflare setup reference

Use this only for missing account details or a Cloudflare error. The bootstrap handles npm dependencies, D1, migrations, the Worker, Turnstile, and the admin Access application.

## Inputs to collect

| Variable | Where to get it / format |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → select the target account → copy **Account ID** from its overview or Workers & Pages. 32 hexadecimal characters; not a zone ID. [Find account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/). |
| `CLOUDFLARE_API_TOKEN` | [My Profile → API Tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token → Custom token**. Use the permissions below and scope account resources to the target account. |
| `ADMIN_EMAILS` | Ask which exact emails may manage subscribers. Comma-separated, maximum 10. This becomes both the Access policy and the Worker's allowlist. |
| `TURNSTILE_HOSTNAMES` | Ask where the product signup forms will run. DNS names only, e.g. `app.example.com,example.net`. No protocol, port, path, or wildcard. Maximum 10 on the shared free widget. |

The agent opens the local setup form or uses the client's secure secret flow to save inputs. Configuration stays in `.env`. Never send the token to a model in order to validate it; use the deployment's Cloudflare API calls.

## Token permissions

Create an account-scoped token with these permissions:

| Account permission | Level |
| --- | --- |
| Workers Scripts | Edit |
| D1 | Edit |
| Turnstile | Edit |
| Access: Apps and Policies | Edit |
| Access: Organizations, Identity Providers, and Groups | Edit |
| Billing | Read |

Cloudflare may show Write instead of Edit, or separate Access Apps/Policies/Organizations/Identity Providers permissions. The corresponding granular permissions work too. Billing Read is used to check plan status; Billing Write is not needed. [Token creation reference](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/).

## Manual steps, only when required

- **No workers.dev subdomain:** initialize it under **Workers & Pages**. The script reads this account-wide setting but does not choose it for the user.
- **No Zero Trust team:** set an available `ACCESS_TEAM_NAME` in `.env` so the script can attempt creation, or finish **Zero Trust → Free** onboarding in the dashboard. Cloudflare may require account/payment details even for Free; the user completes that step. Existing teams are discovered automatically. [Onboarding](https://developers.cloudflare.com/cloudflare-one/setup/).
- **Access app exists but admin returns 401 instead of a login redirect:** check **Zero Trust → Settings → Cloudflare One plan**. An existing team domain does not mean a plan is active. If it says **No plan has been chosen yet**, choose **Zero Trust Free ($0)** and guide the user through Cloudflare's activation screen. Payment details or final checkout/terms remain a human step. Then rerun verification; do not replace resources or disable JWT checks.
- **403 / permission error:** add the exact permission named in the error and confirm the token covers the chosen account. Keep the same `.deploy` state and rerun.
- **Paid or unrecognized plan:** the script stops. Check Workers/Zero Trust plan status and Billing Read access. Do not weaken this guard or change subscriptions automatically.
- **Worker name collision:** use a distinct `WORKER_NAME` before provisioning. If ownership state is already recorded for another installation, retain it and use a separate checkout.

Do not pre-create databases or rotate secrets to resolve an unrelated permission error. Rerun `node scripts/setup.mjs --deploy` after the blocker is fixed.

## Origins and Turnstile

`TURNSTILE_HOSTNAMES=app.example.com` authorizes the widget on that DNS name. The project's dashboard setting must separately allow the exact origin `https://app.example.com`.

After deployment, the user signs in at `/admin/`, creates a project, and copies its **Integration** form. Its Turnstile action is `waitlist-<slug>`. The server checks the returned hostname against the request origin and checks that action. New frontend hostnames are merged into the widget on redeploy; project origins are updated in the dashboard. Parent widget hostnames cover subdomains, but project CORS remains exact.

## Optional settings

For signup email alerts, follow [Operations](OPERATIONS.md#signup-email-alerts). Add and verify the requested destination under **Email Service → Email Routing → Destination addresses**, then onboard a dedicated sender under **Email Sending**. Keep the Free plan. Set `NOTIFY_EMAIL_TO` and `NOTIFY_EMAIL_FROM` together in private `.env` before deployment. The Worker binding restricts delivery to that one verified address; no new API token is needed by the Worker. Existing setup-token permissions cover Worker binding deployment, while onboarding/DNS changes may need the dashboard or additional scoped Email Service/DNS permissions. Do not replace unrelated mail records or choose a paid plan.

Set `WORKER_NAME` before the first run to override `central-waitlist`. Do not change it or the account for an existing installation.

For a custom domain, set `CUSTOM_DOMAIN` to an unused hostname and `CUSTOM_DOMAIN_ZONE_ID` to its existing zone. Add **Zone → Workers Routes → Edit**, **Zone → Zone → Read**, and **Zone → DNS → Read** to the token. The script checks existing ownership and protects `/admin` on both the custom and workers.dev hosts. Retry verification after DNS/certificate propagation.

For a manually managed Access application, set:

```dotenv
ACCESS_MANUAL=1
ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
ACCESS_AUD=your-application-aud
# Optional record:
# ACCESS_APPLICATION_ID=your-application-id
```

Create a self-hosted application targeting this Worker, allow only the admin emails, and configure a login provider. Add public path overrides for `/health`, `/openapi.json`, `/v1/waitlist/*`, `/mcp`, `/v1/connector/subscribers`, `/v1/connector/projects`, and `/v1/connector/stats`; keep every admin path protected. MCP/connector paths enforce their own expiring bearer tokens in the Worker. The automatic deployer configures this after publishing the Worker. For custom domains, a hostname application protecting `/admin` is also supported. Keep manual variables on every deploy and synchronize the Access policy with `ADMIN_EMAILS` yourself. In manual mode the two Access write permissions above are unnecessary; the other four are still required. [Worker Access and path overrides](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

## Completion and cost

The deployer prints the actual API/admin URLs and saves resource IDs in `.deploy/resources.json`. It retries readiness checks while Worker/Access settings propagate, then checks health, OpenAPI, admin login redirects, CORS, and invalid CAPTCHA rejection using a temporary project. If propagation takes longer, rerun verification. It does not complete a real human signup or email-code login.

Expected infrastructure cost is $0 within the account's free limits. Workers allows 100,000 requests/day and 10 ms CPU/request. D1 allows 5 million rows read/day, 100,000 written/day, and 500 MB per database. One signup uses multiple writes. Turnstile Free allows 20 widgets/account and 10 configured hostnames/widget. Quota exhaustion can stop requests; no automatic paid upgrade is enabled.

Limits checked 8 December 2026: [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Turnstile](https://developers.cloudflare.com/turnstile/plans/).
