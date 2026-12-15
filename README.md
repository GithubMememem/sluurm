# Sluurm Launcher

Sluurm is a standalone HTML launcher deployed to GitHub Pages.

- The launcher UI, styles, logo, catalog views, search, library and account screens live in the root `index.html`.
- Games and apps are loaded from the Unblocked-Games catalog through the Sluurm backend.
- Curated GitHub browser games are launched in Sluurm's own full-screen player. Their pages and assets are served through the allowlisted Sluurm proxy; game launches do not open a separate tab or send the player away from Sluurm.
- The Proxy page currently shows an unavailable notice; no general-purpose proxy or external-site browser is connected.
- Sign-up and login use the Railway backend.

## Deployment

GitHub Actions copies the root `index.html` to the Pages artifact and deploys it.

The Node backend lives in `backend/` and runs on Railway. It needs a persistent volume for SQLite, a private `JWT_SECRET`, the `FRONTEND_ORIGIN` setting, and a `PROXY_ALLOWED_HOSTS` list containing only approved catalog hosts. The curated GitHub game host is explicitly allowlisted in `server.js`.
