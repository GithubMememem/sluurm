# Sluurm Launcher

Sluurm is a standalone HTML launcher deployed to GitHub Pages.

- The launcher UI, styles, logo, catalog views, search, library and account screens live in the root `index.html`.
- Games and apps are loaded from the Unblocked-Games catalog through the Sluurm backend.
- Sign-up and login use the Railway backend.
- Launches open through the backend's allowlisted reverse proxy. There are no iframe-based game embeds.

## Deployment

GitHub Actions copies the root `index.html` to the Pages artifact and deploys it.

The Node backend lives in `backend/` and runs on Railway. It needs a persistent volume for SQLite, a private `JWT_SECRET`, the `FRONTEND_ORIGIN` setting, and a `PROXY_ALLOWED_HOSTS` list containing only approved catalog hosts.
