# Sluurm backend

Node.js backend for the Sluurm launcher.

## Features

- SQLite-backed signup/login with bcrypt password hashes and signed expiring tokens.
- Authenticated cross-device profile sync for saved games, followed titles and play history.
- Catalog endpoint to fetch the configured catalog source server-side.
- Optional reverse proxy with legacy host rules plus dynamic full-URL routing restricted by `PROXY_ALLOWED_ORIGINS`.
- Basic health endpoint at `/health`.

## Run locally

Requires Node.js 20 or newer.

```bash
cd backend
npm install
cp .env.example .env
```

Edit `.env` and set `JWT_SECRET` to a random secret of at least 32 characters. Use `PROXY_ALLOWED_HOSTS` for legacy `/proxy/<host>/<path>` routes. Use `PROXY_ALLOWED_ORIGINS` for encoded full-URL routes, with exact origins or narrowly scoped subdomain rules for infrastructure you control. Leave both blank to disable proxying.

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
- `/proxy/:host/*` — legacy route for a hostname in `PROXY_ALLOWED_HOSTS`.
- `/proxy/:host/~/:encodedTarget` — full-URL route; decodes the URL, verifies that its hostname matches the route, and checks the exact HTTPS origin against `PROXY_ALLOWED_ORIGINS`.

## Proxy configuration

For an app hosted at `https://apps.example.com/my-app/`, add `apps.example.com` to `PROXY_ALLOWED_HOSTS` for the legacy route, or add `https://apps.example.com` to `PROXY_ALLOWED_ORIGINS` for the encoded full-URL route.

For unpredictable subdomains belonging to an infrastructure domain you control, a narrowly scoped rule such as `https://*.assets.example.com` is supported. The wildcard matches subdomains only, not the apex domain. Do not add broad shared-hosting suffixes (for example, a wildcard covering every customer's storage bucket). A base64url URL is a transport format, not authorization: the decoded origin must still match a configured rule and resolve only to public addresses. Local, private, loopback and link-local destinations remain blocked.

Do not add domains you do not control or have permission to proxy. Compatibility is not guaranteed for sites that hard-code their original domain, require complex OAuth/cookies, use restrictive CSP, or depend on browser features that cannot run inside the embedded frame.

## Deployment

Deploy on a Node.js host with persistent disk storage. Keep `sluurm.sqlite` on persistent storage, use HTTPS, set `NODE_ENV=production`, and keep `.env` private. Never commit real secrets or the SQLite database.
