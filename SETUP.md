# Agent setup skill

Clone and open this repository in your agent, then say **“Set up and deploy Waitroom.”** You do not need to run setup commands yourself.

| Agent | Explicit invocation |
| --- | --- |
| Claude Code | `/waitroom-setup` |
| Codex | `$waitroom-setup` |

The clone includes native skills at `.claude/skills/waitroom-setup` and `.agents/skills/waitroom-setup`. The agent runs the bootstrap, helps navigate Cloudflare, and opens a local credential form when private details are missing. You enter the token directly in that form; it is saved to the ignored `.env` file without being returned to the agent.

Cloudflare sign-in, email codes, CAPTCHA, or final credential creation may need your interaction. The agent should take you to the relevant step and continue after you finish.

The canonical workflow is [the setup skill](.agents/skills/waitroom-setup/SKILL.md). [cloud.md](cloud.md) is the agent's reference for account IDs, permissions, and Cloudflare errors. [OPERATIONS.md](OPERATIONS.md) covers updates and recovery.
