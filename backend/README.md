# Sluurm backend

Node.js backend for the Sluurm launcher.

## Features

- SQLite-backed signup/login with bcrypt password hashes and signed expiring tokens.
- Authenticated cross-device profile sync for saved games, followed titles and play history.
- Catalog endpoint to fetch the configured catalog source server-side.
- Optional reverse proxy restricted to exact hostnames in `PROXY_ALLOWED_HOSTS`.
- Basic health endpoint at `/health`.

## Run locally

Requires Node.js 20 or newer.

```bash
cd backend
npm install
cp .env.example .env
```

Edit `.env` and set `JWT_SECRET` to a random secret of at least 32 characters. Set `PROXY_ALLOWED_HOSTS` only to exact hostnames you own or are authorized to proxy. Leave it blank to disable proxying.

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
- `/proxy/:host/*` — optional proxy for an allowlisted host.

## Proxy configuration

For an app hosted at `https://apps.example.com/my-app/`, add only `apps.example.com` to `PROXY_ALLOWED_HOSTS`. The launcher can route it through `/proxy/apps.example.com/my-app/`.

Only exact allowlisted hostnames are accepted. Do not add domains you do not control or have permission to proxy. Compatibility is not guaranteed for sites that hard-code their original domain, require complex OAuth/cookies, use restrictive CSP, or depend on service workers.

## Deployment

Deploy on a Node.js host with persistent disk storage. Keep `sluurm.sqlite` on persistent storage, use HTTPS, set `NODE_ENV=production`, and keep `.env` private. Never commit real secrets or the SQLite database.
