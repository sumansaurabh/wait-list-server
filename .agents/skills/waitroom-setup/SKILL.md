---
name: waitroom-setup
description: Set up and deploy Waitroom from a clone or GitHub URL. Use when the user asks to install, configure, or deploy this waitlist service through their agent, including collecting Cloudflare details and navigating account setup.
---

# Set up Waitroom

Own the setup. Run commands yourself; do not give the user a terminal checklist. The user supplies private inputs and completes any protected Cloudflare sign-in or account action.

## Find the checkout

Use the current Waitroom checkout if it contains `scripts/setup.mjs` and `scripts/provision.mjs`. Otherwise clone `https://github.com/sumansaurabh/wait-list-server.git` into an unused directory in the user's workspace. Do not clone inside an installed skill folder or overwrite an existing directory. Read the checkout's `AGENTS.md`; use `cloud.md` only for missing Cloudflare details or an API error.

## Configure through the agent

1. Check Node 22.12+ and npm; activate an existing version manager or handle installation using available tools. Run `node scripts/setup.mjs --check --json` in the checkout. Exit 2 means missing inputs, not a broken project.
2. If configuration is complete, proceed to deployment. Otherwise collect only the missing non-secret details conversationally. When browser tools are available, navigate the Cloudflare dashboard to help find the account ID and API-token page. Explain the exact required permissions from `cloud.md`; do not make the user search the repo.
3. For private input, prefer the client's secure secret control. Otherwise start `node scripts/setup-ui.mjs` as a background process and open the printed `setup_url` in the browser. With no browser tool, run it with `--open` to open the system browser, or give the user the local link. This loopback form collects missing fields and writes `.env` with private permissions. The user must not run a command.
4. Let the user enter the token directly in that form. Hand over the browser when required by the client. Do not inspect password values, the clipboard, request bodies, or form DOM/screenshots after private entry. Wait for the form's process to report `configuration_saved`, or resume when the user returns; then use the redacted doctor again. Do not read `.env` back into the model. If the form times out, restart it and reopen its new link.

Cloudflare login, email codes, CAPTCHA, and final token/permission creation may require user interaction or client approval. Navigate as far as allowed, name the exact step, and resume afterward. Do not promise those steps can be bypassed. Never ask for API tokens in ordinary chat. If exports are stale, clear only the conflicting deployment-variable overrides for the child command without printing their values.

## Deploy and finish

Run `node scripts/setup.mjs --deploy`. It installs the pinned dependencies, runs checks, provisions D1/Turnstile/Access, applies migrations, publishes the Worker, and verifies the endpoints. It needs no global Wrangler install. Keep `.deploy/resources.json`; rerun from the same checkout after fixing the exact reported blocker. Do not select paid plans, modify unrelated resources, delete ownership state, or publish the development entry.

Report the actual API/admin URLs and verification result. Help the user sign in, create the first project, and copy its Integration form. Distinguish automated rejection/authentication checks from a real human signup. Do not claim deployment succeeded without the deployer's live checks.
