# Waitroom agent instructions

This repository is a deployable waitlist service, not an example to rewrite. When the user asks to install or deploy it, complete the setup below. For a code review or local edit, do not deploy to Cloudflare.

## Setup and deployment

1. Check Node.js 22.12+ and npm. Use the machine's existing version manager if needed; stop only if installation needs user action. Do not add Docker or a separate database.
2. Run `node scripts/setup.mjs --check --json`. It needs no npm dependencies, changes nothing, and reports configuration keys without their values. Exit 2 means inputs are missing or invalid; it is not an installation failure.
3. Ask only for the missing inputs, in one short message where possible:
   - `CLOUDFLARE_ACCOUNT_ID`: the target account's 32-character ID.
   - `CLOUDFLARE_API_TOKEN`: an account-scoped token with the permissions in [cloud.md](cloud.md).
   - `ADMIN_EMAILS`: exact emails allowed into admin.
   - `TURNSTILE_HOSTNAMES`: frontend DNS names that will host signup forms.
   Use `WORKER_NAME=central-waitlist` unless the user wants another name. Resolve it before the first deployment. Do not ask for existing values again.
4. Store supplied configuration in the ignored `.env` file, mode 600. `node scripts/setup.mjs --configure` collects missing values in a terminal, hides token input, and preserves existing configuration. With complete exported variables, it saves them without prompting.
5. Run `node scripts/setup.mjs --deploy`. It saves configuration, installs the lockfile dependencies with `npm ci`, and invokes the deployment script. The script runs checks, creates/reuses resources, migrates D1, deploys the production Worker, and verifies the endpoints. Do not run these steps separately unless diagnosing a failure.
6. If Cloudflare blocks a step, use [cloud.md](cloud.md) to request the exact missing permission or manual action, then resume from the same checkout. Do not replace the deployment with a list of instructions when you can execute it.
7. Report the actual API and admin URLs, resource IDs, verification results, and any remaining action. Explain how to sign in, create a project, and copy its Integration form. A successful real signup and email-code sign-in need a human browser; do not claim those passed from the automated smoke tests alone.

## Credentials and authorization

A setup/deploy request authorizes dependency installation, private local storage of supplied credentials, and provisioning this service within the selected Cloudflare account. Keep actions within that scope. Respect the agent client's own approval requirements.

- Prefer the client's secret-input feature. If it has none, ask the user to run `node scripts/setup.mjs --configure` in their own terminal or fill `.env` locally. Never ask for a token in ordinary chat.
- Do not print `.env`, `.dev.vars`, tokens, Authorization headers, subscriber data, or full API error bodies. Use `--check --json` for diagnostics. Do not put tokens in command arguments, prompts sent to another model, issue/PR text, or screenshots.
- Existing exported variables override `.env`, including empty values. If diagnostics disagree with an edited file, check for stale exports without printing them.
- Save only the deployment fields; never dump the user's whole environment. The configuration helper preserves unrelated `.env` settings and rejects symlinks and tracked credential files.
- Never commit `.env`, `.dev.vars`, `.deploy/`, `backups/`, or local databases. Do not force-add ignored files.
- Do not select a paid plan, bypass the free-plan guard, change unrelated resources, or broaden the admin allowlist without the user's explicit instruction. Human sign-in, billing onboarding, and CAPTCHA steps stay with the user.

## Repeat deployments

Keep `.deploy/resources.json`; it is the ownership record, not disposable build output. Generated binding configuration is in `.deploy/wrangler.json`. Do not deploy the root placeholder config directly and do not deploy `wrangler.dev.json`.

Use `node scripts/setup.mjs --deploy` again for updates or failed-run recovery. Do not change the stored account/Worker identity or delete state to work around a collision. For a genuinely separate installation, use a separate checkout and a distinct Worker name. Keep manual Access variables in `.env` on every run.

## Working on the code

| Area | Location |
| --- | --- |
| Production API, admin routes, security | `src/index.ts`, `src/security.ts`, `src/validation.ts` |
| Dashboard | `src/ui/` |
| Loopback-only development entry | `src/dev.ts`, `wrangler.dev.json` |
| Database schema | `migrations/` |
| Setup and safe configuration storage | `scripts/setup.mjs`, `scripts/configuration.mjs` |
| Cloud resource ownership/provisioning | `scripts/provision.mjs`, `scripts/deploy.mjs` |
| API reference source | `scripts/openapi.mjs` → `openapi.json` |

Use `npm run dev` for local work. Local data is separate from production and the development dashboard skips Access only on loopback. Production must keep JWT protection on every admin route.

Run `npm run check` after code changes. For dashboard changes, also run `npm run test:browser` with Playwright Chromium installed. Keep runtime dependencies small, bind SQL values, preserve duplicate-response privacy, and add migrations rather than editing an applied migration. The setup must work from a fresh clone without globally installed Wrangler.

For operating commands and restore cutover, read [OPERATIONS.md](OPERATIONS.md). Do not restore or delete production data as part of routine setup.
