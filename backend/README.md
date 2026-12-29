# Sluurm backend

Node.js backend for the Sluurm launcher.

## Features

- SQLite-backed signup/login with bcrypt password hashes and signed expiring tokens.
- Authenticated cross-device profile sync for saved games, followed titles and play history.
- Catalog endpoint to fetch the configured catalog source server-side.
- Reverse proxy for any publicly reachable HTTPS website on port 443, with navigation and asset rewriting.
- Basic health endpoint at `/health`.

## Run locally

Requires Node.js 20 or newer.

```bash
cd backend
npm install
cp .env.example .env
```

Edit `.env` and set `JWT_SECRET` to a random secret of at least 32 characters. The proxy does not use a site allowlist: any public HTTPS destination on port 443 can be entered.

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
- `/proxy/:host/*` — proxy a public HTTPS hostname and path.
- `/proxy/:host/~/:encodedTarget` — proxy a full HTTPS URL after verifying that its hostname matches the route.

## Profile route matching

The authenticated `GET /api/profile/me` route is registered before `GET /api/profile/:username`. Express matches routes in declaration order, so the static `me` path must come first or it is treated as a public username and returns a misleading 404. Keep the route-order regression test in `tests/profile-route-order.test.js` when changing profile endpoints.

Run the backend tests with `npm test` from this directory.

## Proxy behavior

The proxy accepts any public HTTPS website on the standard port (443), including external navigation, scripts, stylesheets, images, APIs and WebSocket connections where supported. Outbound HTTP requests identify the proxy client with the literal `User-Agent: curl` header. This is a client-identification header only; it does not impersonate a browser or bypass site verification. It rewrites cross-origin links and assets back through Sluurm. Private, loopback, link-local and other non-public IP destinations remain blocked, and DNS is checked again when connecting to reduce DNS-rebinding risks. Some websites may still be incompatible with embedded browsing because of authentication flows, browser restrictions or site-specific behavior.

## Deployment

Deploy on a Node.js host with persistent disk storage. Keep `sluurm.sqlite` on persistent storage, use HTTPS, set `NODE_ENV=production`, and keep `.env` private. Never commit real secrets or the SQLite database.
