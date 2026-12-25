# Baking Inspiration Board

Sabrina's baking board as a real web app. Live: https://baking-inspiration-board.vercel.app

## Stack (migrated Dec 25, 2026 from vanilla HTML/CSS/JS)
- **Frontend:** Next.js 15 (App Router) + React 19 + TypeScript (`app/page.tsx`)
- **Backend:** Next.js API routes (`app/api/*`) + Neon Postgres layer (`lib/db.ts`,
  `@neondatabase/serverless`) — activates when `DATABASE_URL` exists.
- **Data:** `public/data.json` — 59 recipes + 10 fresh ideas exported from the Muse board.
- Old vanilla version preserved in `legacy-vanilla/`.

## Run locally
`npm install && npm run dev` · typecheck: `npm run typecheck` · build: `npm run build`

## Features
Search, category/tag filters, grouped variants with version switcher, per-person
pantry + need-to-get (prep notes like "room temperature / for dusting" stripped),
favorites, done checkbox + count, star ratings + reviews, bake-photo uploads,
Bake Today generator, NYT-style recipe view with ½×–3× scaler, baking mode
(step-by-step, wake lock, read-aloud), click-outside/Escape closes modals,
Instagram embeds, fresh ideas.

## Profiles / logins — status
Per-person profiles currently in browser localStorage (same `bakingProfilesV1`
key as the vanilla site, so existing profiles carry over) — device-local,
no password, NOT secure auth, not shared across devices. Checked Dec 25, 2026:
Vercel project has **no env vars yet**, so Neon is not connected.

Neon setup Dec 25, 2026: `neon init` linked org org-gentle-shape-31887560 /
project nameless-cloud-16694130 / branch production, created `neon.ts`
(auth: false) and installed Neon agent skills (.agents/skills). `neon deploy`
is BLOCKED on sign-in: this session has no Neon credential. Sabrina: create an
API key at https://console.neon.tech/app/settings/api-keys and set NEON_API_KEY
as a secret (never paste in chat), or run `neon login` in a browser session.
Then: `neon deploy` (pulls DATABASE_URL into .env.local, gitignored), set the
same DATABASE_URL in Vercel env, redeploy. App code is already wired:
`/api/state` GET/POST syncs bakers/pantry/favorites/done/ratings/reviews/photos
to Neon tables (schema auto-created), frontend merges cloud + local profiles
and debounce-saves; `/api/health` pings the DB. Auth: named profiles only
until Neon Auth is enabled in neon.ts (auth: true) + wired.

## Not carried over
- Instagram 3-hour auto-refresh (Muse board does it with Sabrina's connected IG).
- Reel snapshot photos in Muse blob storage (Instagram embeds instead).

## GitHub
Repo: https://github.com/sabpdo/baking-inspiration-board — pushes to `main`
auto-deploy via Vercel git integration (linked Dec 25, 2026, framework preset Next.js).
