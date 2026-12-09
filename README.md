# Waitroom

A shared waitlist API and admin dashboard for your products. One Cloudflare Worker serves both; D1 stores signups, Turnstile protects submissions, and Cloudflare Access restricts admin access.

![Waitroom dashboard with project totals, subscriber search, signup sources, and exports](docs/images/dashboard.jpg)

*Dashboard preview with example projects and subscribers.*

## Clone it and ask your agent

Open the clone in Claude Code or Codex and say **“Set up and deploy Waitroom.”** The repository includes a native setup skill:

- Claude Code: `/waitroom-setup`
- Codex: `$waitroom-setup`

The agent handles commands, dependencies, Cloudflare navigation, and deployment. When credentials are missing, it opens a local form for you to enter them securely. You do not need to run setup commands yourself.

[Setup skill](.agents/skills/waitroom-setup/SKILL.md) · [Agent setup](SETUP.md) · [Cloudflare reference](cloud.md)

## What you get

- Multiple projects with unique slugs, allowed origins, and metadata.
- Email deduplication per project, subscriber search, deletion, and CSV/JSON exports.
- Project archiving and copyable frontend signup forms.
- Server-side CAPTCHA checks, IP/project rate limits, and Access JWT validation.
- Read-only MCP tools and connector APIs for recent signups, projects, and totals.
- Optional email alerts for new signups, with queued retries and a dashboard test button.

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

## Project settings

Select a project and open **Settings** to configure its allowed frontend origins, metadata, and signup status. Archiving a project closes signups while keeping its subscribers.

![Project settings showing exact allowed origins, JSON metadata, and active or archived status](docs/images/project-settings.jpg)

## Frontend integration

Open **Integration** to copy the project's endpoint and signup form. The panel also checks whether the configured origins are covered by your Turnstile widget.

![Frontend integration panel with the project endpoint, Turnstile hostname coverage, and copyable signup snippet](docs/images/frontend-integration.jpg)

*Settings and integration screenshots use example domains and data.*

## Ask your agent about signups

“Connect Codex to Waitroom for the `orbit` project and show the latest 10 signups.” The agent creates an expiring, read-only token and configures the MCP client. Tokens can be limited to one project and revoked immediately. [MCP and connector setup](MCP.md).

## Local development

The agent can start the dashboard with `npm run dev`; it runs at `http://127.0.0.1:8787/admin/`. Local admin access skips sign-in on loopback and uses separate data. Production keeps Access authentication.

## Limits and maintenance

Expected cost is $0 within Cloudflare Free limits; the deployer never enables a paid plan. Project count has no software cap, but database capacity and account quotas apply. The service shares one free Turnstile widget, with up to 10 configured hostnames. See [cloud.md](cloud.md#completion-and-cost).

Use `npm run check` for source changes. [OPERATIONS.md](OPERATIONS.md) covers updates, exports, and database recovery. [openapi.json](openapi.json) is the API reference. Credentials and deployment state remain local and gitignored.
