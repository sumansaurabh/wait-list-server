# Waitroom

A shared waitlist API and admin dashboard for your products. One Cloudflare Worker serves both; D1 stores signups, Turnstile protects submissions, and Cloudflare Access restricts admin access.

## Give it to your agent

Clone the repo, open it in Claude Code, Codex, Gemini CLI, or another coding agent, and ask:

> Read AGENTS.md. Set up and deploy Waitroom to my Cloudflare account. Ask for missing details, save credentials privately, install dependencies, and verify the deployment.

The agent follows [AGENTS.md](AGENTS.md). It collects only missing account/token details, admin emails, and frontend hostnames. The bootstrap installs pinned npm dependencies and deploys the service. Cloudflare sign-in or account onboarding may need a manual step; the agent should resume afterward.

[Launch commands and direct setup](SETUP.md) · [Cloudflare inputs and permissions](cloud.md)

## What you get

- Multiple projects with unique slugs, allowed origins, and metadata.
- Email deduplication per project, subscriber search, deletion, and CSV/JSON exports.
- Project archiving and copyable frontend signup forms.
- Server-side CAPTCHA checks, IP/project rate limits, and Access JWT validation.

```mermaid
flowchart LR
    Frontend[Product frontend] -->|Signup and Turnstile token|API
    Admin[Admin browser] --> Access[Cloudflare Access]
    Access --> Dashboard
    subgraph Worker[One Cloudflare Worker]
        API[Public signup API]
        Dashboard[Private admin dashboard]
    end
    API -->|Verify token|Turnstile[Turnstile]
    API --> DB[(D1)]
    Dashboard --> DB
```

`POST /v1/waitlist/:project` accepts an email and fresh Turnstile token; name, source, and metadata are optional. No private API key belongs in a frontend. Create a project after deployment and copy its **Integration** form. New and duplicate registrations receive the same response.

Every `/admin` route requires Cloudflare Access in production. The default login uses a code emailed to an allowed admin address. Public health and OpenAPI routes contain no subscriber data.

## Run without an agent

With Node.js 22.12+ and npm:

```sh
node scripts/setup.mjs
```

This asks for missing configuration, stores `.env` privately, installs dependencies, and deploys. It must run in a terminal for hidden token entry. For local UI work only:

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:8787/admin/`. Local admin access skips sign-in on loopback and uses separate data. Production keeps Access authentication.

## Limits and maintenance

Expected cost is $0 within Cloudflare Free limits; the deployer never enables a paid plan. Project count has no software cap, but database capacity and account quotas apply. The service shares one free Turnstile widget, with up to 10 configured hostnames. See [cloud.md](cloud.md#completion-and-cost).

Use `npm run check` for source changes. [OPERATIONS.md](OPERATIONS.md) covers updates, exports, and database recovery. [openapi.json](openapi.json) is the API reference. Credentials and deployment state remain local and gitignored.
