# Waitroom agent instructions

This repository is a deployable waitlist service, not an example to rewrite. When the user asks to install or deploy it, complete the setup below. For a code review or local edit, do not deploy to Cloudflare.

## Setup and deployment

Use the repo-local [waitroom-setup skill](.agents/skills/waitroom-setup/SKILL.md) for installation and deployment requests. Claude Code discovers its adapter under `.claude/skills/waitroom-setup`; Codex discovers `.agents/skills/waitroom-setup`. Execute the commands yourself and guide account navigation. Do not respond to missing configuration with a terminal checklist for the user.

Run the redacted setup doctor first. Collect only missing inputs; open the loopback setup form with `node scripts/setup-ui.mjs` (or `--open` for the system browser) for private credential entry. The form saves `.env` directly. Then run `node scripts/setup.mjs --deploy` and report the actual endpoints and verification results. Read `cloud.md` when a Cloudflare detail or permission is missing.

## Credentials and authorization

A setup/deploy request authorizes dependency installation, private local storage of supplied credentials, and provisioning this service within the selected Cloudflare account. Keep actions within that scope. Respect the agent client's own approval requirements.

- Prefer the client's secret-input feature. Otherwise launch the local setup form for the user; do not ask them to run commands. Never ask for a token in ordinary chat or inspect the form's private inputs.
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
| Read-only MCP/REST connectors, token management | `src/connector.ts`, `scripts/connector.mjs`, `scripts/mcp-stdio.mjs`, `MCP.md` |
| Signup email alerts, retries and sender configuration | `src/notifications.ts`, `scripts/notification-config.mjs`, `OPERATIONS.md` |
| Dashboard | `src/ui/` |
| Loopback-only development entry | `src/dev.ts`, `wrangler.dev.json` |
| Database schema | `migrations/` |
| Setup and safe configuration storage | `scripts/setup.mjs`, `scripts/setup-ui.mjs`, `scripts/configuration.mjs` |
| Cloud resource ownership/provisioning | `scripts/provision.mjs`, `scripts/deploy.mjs` |
| API reference source | `scripts/openapi.mjs` → `openapi.json` |

Use `npm run dev` for local work. Local data is separate from production and the development dashboard skips Access only on loopback. Production must keep JWT protection on every admin route.

Run `npm run check` after code changes. For dashboard changes, also run `npm run test:browser` with Playwright Chromium installed. Keep runtime dependencies small, bind SQL values, preserve duplicate-response privacy, and add migrations rather than editing an applied migration. The setup must work from a fresh clone without globally installed Wrangler.

For operating commands and restore cutover, read [OPERATIONS.md](OPERATIONS.md). Do not restore or delete production data as part of routine setup.

For a request to connect an MCP client or read recent signups through an agent, follow [MCP.md](MCP.md). Run connector setup yourself, prefer project scope, and configure the requested client using generated config files. Do not print or read `.deploy/connectors/*.json` credential contents into a model; only the `*.claude.json` and `*.codex.toml` client configs are safe to inspect. Never broaden scope, replace another client's configuration, or fetch subscriber PII unless requested. A code-only connector change does not authorize deployment or client installation.
