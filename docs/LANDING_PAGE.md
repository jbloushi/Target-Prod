# Landing page (target-kw.com `/`)

The public home page at `/` is a static, bilingual (Arabic/English) brand page. Every other path (`/login`, `/track/:trackingNumber`, `/dashboard`, …) is the React platform, unchanged.

## How it is wired

| Piece | Where | Notes |
|---|---|---|
| Markup | `frontend/index.html`, inside `<div id="landing-page-shell">` | **Synced**: edit in the landing project, not here |
| Head boot | `frontend/index.html` `LANDING-HEAD` block → `public/landing/boot.js` | External script (CSP `script-src 'self'`). On `/` only it sets `lang`/`dir`, adds `html.is-landing` and loads `landing.css`. On any other path it adds `html.is-app` so the landing is hidden, and nothing about the app changes |
| Styles | `public/landing/landing.css` | Precompiled Tailwind v4 (the app stays on Tailwind v3; the two never meet). Versioned with `?v=<hash>` because nginx caches `.css`/`.js` for a year |
| Script | `frontend/src/landing/` | `main.js` (language, contact links, tracking form, login/dashboard link, reveals), `scene/hero.js` (three.js hero, lazy) |
| Contact details | `frontend/src/landing/site.config.json` | WhatsApp, phones, email, Instagram, tracking/login URLs |
| Assets | `frontend/public/landing/` | Fonts (self-hosted), logos, brand film, patterns |
| Entry split | `frontend/src/index.jsx` | `/` → `import('./landing/main.js')`; else remove the landing markup and `import('./appEntry.jsx')` (the app plus its CSS) |

### Platform links
- **Track:** the hero form sends visitors to `/track/<NUMBER>` (same tab). That's `PublicTrackingLandingPage`, which works without logging in. Accepted: letters, digits and hyphens, e.g. `TRK-KW-100234`, `DGR-10029`, `TGR…`.
- **Login:** header and mobile menu link to `/login`. When `localStorage.token` exists (already signed in), the same button shows **Dashboard / لوحة التحكم** and links to `/dashboard`.

## Updating the landing page
The source of truth is the standalone landing project (Vite + Tailwind v4, brand tokens, video tooling). After changing it:

```bash
# in the landing project
node tools/sync-to-target-prod.mjs <path-to-Target-Prod>
# then in Target-Prod/frontend
npm run lint && npm test && npm run build
```

The sync rebuilds `landing.css`, copies `public/landing/` and `src/landing/`, and rewrites the shell markup plus the `LANDING-HEAD` block. It is idempotent.

## Deploying
`deploy_vps.sh` deploys **origin/main** (`git reset --hard origin/main`, then `npm run build` in `frontend`). A branch goes live only after it is merged into `main` and the deploy runs. No nginx or server change is needed: `/` is still served by `index.html`.
