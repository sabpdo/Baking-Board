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

To enable real cloud logins:
1. Vercel dashboard → project `baking-inspiration-board` → Storage/Marketplace →
   Neon (installed, free tier) → create/connect database → adds `DATABASE_URL`.
2. Enable Neon Managed Better Auth (or Clerk via Marketplace), add its keys.
3. Run `SCHEMA_SQL` from `lib/db.ts`, add API routes for bakers/pantry/favorites/
   done/ratings/photos (photos → Vercel Blob), point `app/page.tsx` at them.
   `/api/health` reports database/auth status live.

## Not carried over
- Instagram 3-hour auto-refresh (Muse board does it with Sabrina's connected IG).
- Reel snapshot photos in Muse blob storage (Instagram embeds instead).

## GitHub
Push blocked: Muse GitHub app can't create repos (403). Sabrina: create empty
repo `baking-inspiration-board` at github.com/new, select it at
https://github.com/apps/meta-muse-ai/installations/new — then code can be pushed
and Vercel linked for auto-deploy.
