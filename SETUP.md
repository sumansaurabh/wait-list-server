# Set up with an agent

Run from the repository root. The agent needs filesystem/terminal access and network access to npm and Cloudflare. Do not use a headless run for a first setup that still needs user input.

```sh
git clone https://github.com/sumansaurabh/wait-list-server.git
cd wait-list-server
```

Choose an installed CLI:

```sh
# Codex
codex "Read AGENTS.md and deploy Waitroom. Collect missing details, keep secrets local, and verify the deployment."

# Claude Code
claude "Read AGENTS.md and deploy Waitroom. Collect missing details, keep secrets local, and verify the deployment."

# Gemini CLI
gemini -i "Read AGENTS.md and deploy Waitroom. Collect missing details, keep secrets local, and verify the deployment."
```

Codex reads `AGENTS.md`; `CLAUDE.md` and `GEMINI.md` import the same instructions. Other agents can read `AGENTS.md` explicitly. Use the CLI's normal permissions and sign-in flow; no bypass flags are needed. If the CLI is missing, use its official installer: [Codex](https://github.com/openai/codex), [Claude Code](https://code.claude.com/docs/en/overview), [Gemini CLI](https://geminicli.com/docs/get-started/installation/).

## Bootstrap commands

These work with Node.js 22.12+ before `npm ci`:

| Command | Behavior |
| --- | --- |
| `node scripts/setup.mjs --check --json` | Read-only local diagnostics; reports keys, never values. Exit 2 means configuration is incomplete. |
| `node scripts/setup.mjs --configure` | Collect missing fields in a terminal and save `.env` with private permissions. Token input is hidden. Complete exported variables can be saved without prompting. |
| `node scripts/setup.mjs --deploy` | Save configuration, install lockfile dependencies, and run checks/provision/deploy/verify. Missing values are prompted only in a terminal. |
| `node scripts/setup.mjs` | Same guided flow as `--deploy`. |

If the agent cannot collect a token through a secure input control, run `--configure` yourself or enter it in `.env` locally. The agent then resumes with `--deploy`. Configuration files are never sent to an external model to validate credentials.

The agent should use [cloud.md](cloud.md) for account ID/token instructions, required permissions, and Cloudflare errors. It should ask for only what diagnostics say is missing. Node/npm are the only machine prerequisites; Wrangler and the service dependencies are installed locally from the lockfile.

## Expected result

The deployment prints the actual public API URL, admin URL, and resource IDs. Keep `.deploy/resources.json` for reruns. Open admin, sign in, create a project, and copy its Integration form. A successful browser signup is the final human check; automated verification tests CAPTCHA rejection and admin protection.

After configuration, `npm run deploy`, `npm run verify`, `npm run backup`, and `npm run restore -- /path/to/backup.sql` all load `.env` automatically. Existing exported values take precedence. Use the full bootstrap for a fresh checkout; `npm run deploy` assumes dependencies are already installed.
