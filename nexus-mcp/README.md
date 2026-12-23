# Nexus MCP

Independent Playwright + Chromium browser automation exposed as a Streamable HTTP MCP server.

## Capabilities

- Public web search and page reading
- Persistent browser tabs, navigation, click, fill, wait and screenshots
- DevTools-style DOM outline, console/page errors, network request log and performance timing
- Health endpoint at /health and authenticated MCP endpoint at /mcp

## Security

- Every MCP request requires a bearer token (32+ characters).
- Browser navigation and subresources are restricted to public HTTP(S) destinations; local, loopback, private and link-local networks are blocked.
- No cookie values, passwords, local storage values, or browser profile files are exposed.
- No arbitrary shell, filesystem, or unrestricted JavaScript execution tool is exposed.
- Use only on websites and accounts you are authorized to access. Browser automation does not bypass site access controls.

## Deploy

Deploy this directory as a Railway service with Node 20+ and Chromium. Set:
- MCP_AUTH_TOKEN: a long random secret (at least 32 characters)
- PORT: Railway supplies this automatically

The service listens on 0.0.0.0 and exposes /mcp and /health.
