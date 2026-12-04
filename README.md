# Sluurm

A movie and series discovery interface built with React and Vite.

## Run locally

```bash
npm install
npm run dev
```

## Deploy to Cloudflare Pages

1. Open [Cloudflare Pages](https://pages.cloudflare.com/) and create a project connected to this GitHub repository.
2. Select the `main` branch.
3. Use these build settings:
   - **Framework preset:** Vite
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Root directory:** `/` (repository root)
4. Deploy. Future pushes to `main` will trigger new deployments.

The Vite base path is `/` for a Pages project served from its own domain (for example, `sluurm.pages.dev`). No API key or environment variable is required for the current public catalogue integration.

## Credits

The poster card and Swiper carousel components are adapted from [Cinejoy](https://github.com/Omarhussien072/Cinejoy), used under its MIT License. The original copyright and license notice are retained in this repository's `CINEJOY-LICENSE.txt`.

Catalogue metadata is provided by Cinemeta. Sluurm does not host or provide movie files.
