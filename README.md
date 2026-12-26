# Baking Hub

Sabrina's saved baking recipes as a real web app — clean, minimalist,
NYT Cooking-inspired: cream paper, serif headlines, thin rules, and original
Three.js line-drawn baking icons (whisk, rolling pin, croissant, cupcake,
oven mitt, mixing bowl, wheat) that draw themselves in and respond to the
cursor. Live: https://baking-inspiration-board.vercel.app (URL/repo name
unchanged; display name is Baking Hub).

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
Named baker profiles (no password, not secure auth), synced to Neon Postgres
via `/api/state` (pantry/favorites/done/ratings/reviews/photos/imported
recipes), with localStorage (`bakingProfilesV1`) as the on-device copy.
`/api/health` reports `neon-connected` when the database is reachable.

## Not carried over
- Instagram 3-hour auto-refresh (Muse board does it with Sabrina's connected IG).
- Reel snapshot photos in Muse blob storage (Instagram embeds instead).

## GitHub / deploy
Repo: `sabpdo/baking-inspiration-board`, branch `main`. Vercel auto-deploys
on push to main.

## AI assistant + import (Dec 25, 2026)
- **One key: `OPENAI_API_KEY`** in Vercel env vars (server-only, never client,
  never paste in chat). Covers text Q&A/substitutions/import cleanup (mini
  models), voice walkthrough (Realtime mini), reel transcription, TTS
  read-aloud, vision photo import. `ANTHROPIC_API_KEY` also accepted for text.
  No key = local recipe mode (next/repeat/amounts/ingredients/timers from
  recipe data) — clearly labeled in UI, never fake AI.
- **Import tab:** URL (JSON-LD/OpenGraph via `/api/import`), paste caption/text,
  photo scan (`/api/import-photo`, needs OpenAI key), manual entry. Preview +
  edit, saved per-baker (`imported_recipes` JSONB in Neon when connected),
  "Imported" badge, full baking mode/read-aloud/assistant support.
- **Read-aloud focus:** Listen button on recipe (pause/resume/speed), baking
  mode auto-read + speed, step list with current highlighted/others dimmed,
  wake lock, multiple named auto-timers parsed from step text, grocery list
  copy/download.
- **Benchmarked vs ReciMe/Paprika/Crouton/Pestle/SideChef/Samsung Food/NYT.**
  Roadmap (not built, not faked): meal planning/calendar, cook-together/share,
  grocery delivery handoff, realtime voice (needs key + WebRTC wiring).

## Quick wins (Dec 26, 2026)
- AI-key/setup notes hidden from public UI: graceful "Local recipe mode"
  label only; setup instructions live collapsed under Bakers → Settings / setup.
- Mobile tap equivalents: recipe-types dropdown tap-to-open/close (hover
  only on hover-capable devices, outside-tap/Escape closes); Watch reels
  first tap reveals summary/tags, second tap (or Open recipe) opens.
- Active filter pills (search / type / tag / favorites / done), each
  removable, plus Clear all filters (also in empty states).
