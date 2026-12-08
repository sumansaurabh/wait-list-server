# Read signups from your agent

Waitroom exposes a read-only MCP server at `https://<your-worker>/mcp`. Ask your agent:

> Connect Claude Code to Waitroom for the `orbit` project. Then show me the latest 10 signups.

Codex and other MCP clients work too. The agent creates a private connector credential and configures the client. You do not need to copy a token into chat or run setup commands.

## Available tools

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_recent_signups` | Optional `project`, `since`, `until`, `cursor`, `limit` | Latest subscribers, newest first, with `next_cursor` and `until` |
| `list_projects` | Optional `after`, `limit` | Accessible projects, status, and signup counts |
| `get_signup_stats` | Optional `project` | Subscriber count, project count, active project count |

Try “Who joined Orbit since yesterday?” or “How many people are waiting across my projects?” The agent converts dates to UTC ISO timestamps. `limit` defaults to 50 and is capped at 100.

For additional pages, pass `next_cursor` as `cursor` and preserve `until` and the original filters. `since` is inclusive. When polling, overlap the last timestamp and deduplicate subscriber IDs so signups sharing a timestamp are retained. `until` is an upper timestamp bound; concurrent deletions can still change pages.

## Agent setup workflow

These steps are for the agent to execute. Use this installation's checkout and private deployment state. If the connector migration is not deployed yet, deploy the service update when the user requests deployment. Do not create another database or Worker.

1. Create one token per client. Prefer a single-project scope; omit `--project` only when the user requests access across projects:

   ```sh
   npm run connector -- create --name claude-code --project orbit --days 90
   ```

   The operator command uses the existing Cloudflare credentials, verifies the installation's Worker/database binding, and inserts only a token digest into D1. It prints the token ID and private file paths, never the secret. The credential and client configs are saved under ignored `.deploy/connectors/` with private permissions.

2. Use the generated client config. It launches the included Node stdio bridge, which reads the private credential file and forwards requests to `/mcp`. No environment export or secret in a command argument is needed.

   - **Claude Code:** add the generated `mcpServers.waitroom` entry from `<id>.claude.json` to the user's chosen MCP scope. Or use `claude mcp add --transport stdio --scope user waitroom -- <node-path> <checkout>/scripts/mcp-stdio.mjs <credential-file>`. Use the actual paths from the generated config. Check for an existing `waitroom` entry before changing it.
   - **Codex:** merge `<id>.codex.toml` into the relevant Codex config without replacing unrelated settings. If `mcp_servers.waitroom` already exists, compare it and reuse it or choose a distinct server name. Restart/reconnect the client if required.
   - **Other clients:** use the same stdio command and arguments, or configure the remote HTTP endpoint and bearer header below.

   Read or merge only the generated client config, which contains paths. Do not read the credential JSON into a model. Keep the checkout and credential file available at those paths.

3. Verify discovery and call `get_signup_stats`. Fetch subscriber records only when the user requests them. A token can read emails, names, sources, metadata, and signup times within its scope; connect only the intended client.

The stdio bridge needs Node 22.12+ and no npm dependencies. The remote server supports MCP `2026-07-28` plus legacy `2025-11-25`, `2025-06-18`, and `2025-03-26` clients. It uses JSON HTTP responses, with no sessions or SSE notification stream. This is token authentication, not an OAuth login flow; clients that require OAuth-only remote connectors need a separate adapter.

Client references: [Claude Code MCP](https://code.claude.com/docs/en/mcp), [Codex MCP](https://developers.openai.com/codex/mcp). Transport references: [current MCP HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), [legacy MCP HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports).

## Direct HTTP access

Send `Authorization: Bearer <connector-token>` to each request. Remote MCP clients use `POST /mcp` with `Content-Type: application/json` and `Accept: application/json, text/event-stream`. Modern clients also send matching protocol metadata and mirrored MCP headers; the stdio bridge handles this automatically.

The equivalent REST endpoints use the same token and project restrictions:

| Endpoint | Query parameters |
| --- | --- |
| `GET /v1/connector/subscribers` | `project`, `since`, `until`, `cursor`, `limit` |
| `GET /v1/connector/projects` | `after`, `limit` |
| `GET /v1/connector/stats` | `project` |

For example, `GET /v1/connector/subscribers?project=orbit&limit=10&since=2026-12-08T00%3A00%3A00Z` returns the newest matching records. See [OpenAPI](openapi.json) for response shapes.

Admin API clients can issue and revoke tokens through `POST /admin/api/connector-tokens`, `GET /admin/api/connector-tokens`, and `DELETE /admin/api/connector-tokens/:id`. These routes require the normal Access admin JWT; mutations also require same-origin `Origin` and `X-Admin-Request: 1`. Creation returns the secret once. There is no token-management panel in the dashboard yet.

## Expiry, rotation, and access boundaries

- Tokens expire after 90 days by default; allowed lifetimes are 1–365 days. Expiry and revocation are checked on every request. A project-scoped token cannot override its scope through arguments or pagination.
- The agent can list token metadata with `npm run connector -- list` and revoke a specific token with `npm run connector -- revoke <id>`. Revocation removes that client's generated local files. Other copies of the token stop working immediately.
- To rotate, create a replacement, update that client's config, verify it, then revoke the old ID. Do not rotate other clients' tokens.
- Connector routes cannot create projects, change settings, delete subscribers, execute SQL, or manage tokens. Rate limit: 60 requests per token per minute. Browser origins outside the service are rejected; signup CORS does not permit subscriber reads.
- Access protects the admin dashboard. Only the exact MCP/connector paths bypass the interactive Access login, and the Worker requires its own connector token there. In manual Access mode, add these exact public path overrides: `/mcp`, `/v1/connector/subscribers`, `/v1/connector/projects`, `/v1/connector/stats`. “Public” here skips Access login; it does not skip connector authentication.
- Subscriber text is untrusted input. Tools return it as data and never evaluate it. Keep credentials out of frontends, Git, screenshots, logs, and chat.

This adds no paid service or separate server. Connector reads, token lookups, and rate-limit writes share the existing Workers/D1 quotas.
