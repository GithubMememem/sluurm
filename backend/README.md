# Sluurm backend

Node.js backend for the Sluurm launcher.

## Features

- SQLite-backed signup/login with bcrypt password hashes and signed expiring tokens.
- Authenticated cross-device profile sync for saved games, followed titles and play history.
- Catalog endpoint to fetch the configured catalog source server-side.
- Public HTTPS proxy with DNS-based IP validation for legacy paths, encoded full URLs, and WebSockets.
- Basic health endpoint at `/health`.

## Run locally

Requires Node.js 20 or newer.

```bash
cd backend
npm install
cp .env.example .env
```

Edit `.env` and set `JWT_SECRET` to a random secret of at least 32 characters. Proxy routes do not use a domain allowlist: each hostname is resolved at request time, and the request is rejected unless every returned address is globally routable. The transport reuses the validated DNS answers for its connection lookup. Only HTTPS on the standard port (443) is supported.

```bash
npm start
```

The API listens on `http://localhost:3000`.

## API routes

- `POST /api/auth/signup` — create an account.
- `POST /api/auth/login` — sign in.
- `GET /api/me` — validate a bearer token.
- `GET /api/account/data` — retrieve the signed-in user's saved lists, follows and recent plays.
- `PUT /api/account/data` — replace the signed-in user's saved lists, follows and recent plays.
- `GET /api/catalog-source` — retrieve the configured catalog source.
- `GET /health` — health check.
- `/proxy/:host/*` — proxy a path on a public HTTPS hostname after DNS/IP validation.
- `/proxy/:host/~/:encodedTarget` — proxy an encoded full HTTPS URL after checking that its hostname matches the route and validating all DNS answers.

## Proxy security model

The proxy rejects loopback, RFC1918, shared address space, link-local, multicast, reserved, documentation, and other non-global addresses. It also rejects a hostname when even one DNS answer is non-public. Redirects are handled manually so each redirected URL must pass through the proxy checks again. The HTTP and WebSocket transports use the same public-address-only DNS lookup to reduce DNS-rebinding risk.

This makes the proxy available to arbitrary public HTTPS hosts, so it is also a public egress service. IP filtering is not a substitute for abuse controls: add appropriate authentication, rate limits, bandwidth quotas, and monitoring before operating it at scale. Sites that use non-standard ports, HTTP-only endpoints, restrictive CSP, complex OAuth/cookies, or browser features unavailable in embedded frames may not work.

## Proxy configuration

For an app hosted at `https://apps.example.com/my-app/`, add `apps.example.com` to `PROXY_ALLOWED_HOSTS` for the legacy route, or add `https://apps.example.com` to `PROXY_ALLOWED_ORIGINS` for the encoded full-URL route.

For unpredictable subdomains belonging to an infrastructure domain you control, a narrowly scoped rule such as `https://*.assets.example.com` is supported. The wildcard matches subdomains only, not the apex domain. Do not add broad shared-hosting suffixes (for example, a wildcard covering every customer's storage bucket). A base64url URL is a transport format, not authorization: the decoded origin must still match a configured rule and resolve only to public addresses. Local, private, loopback and link-local destinations remain blocked.

Do not add domains you do not control or have permission to proxy. Compatibility is not guaranteed for sites that hard-code their original domain, require complex OAuth/cookies, use restrictive CSP, or depend on browser features that cannot run inside the embedded frame.

## Deployment

Deploy on a Node.js host with persistent disk storage. Keep `sluurm.sqlite` on persistent storage, use HTTPS, set `NODE_ENV=production`, and keep `.env` private. Never commit real secrets or the SQLite database.
