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

## Accounts (real passwords, Dec 26, 2026)
Baker accounts with passwords, stored in Neon Postgres:
- Passwords are scrypt-hashed with a per-account salt (`lib/auth.ts`,
  node:crypto; format `scrypt$N$r$p$salt$hash`) — never plaintext.
- Session: random token in an httpOnly `baking_session` cookie
  (SameSite=Lax, Secure in production, 30 days); only its SHA-256 hash
  is stored (`baker_sessions`).
- **Existing named profiles (Sabrina, Ben, ...) are claimed in place:**
  tap your name under Log in, set a password, and the same `bakers`
  row keeps its pantry/favorites/done/ratings/reviews/photos/imported
  recipes. The on-device copy is union-merged in at claim, so nothing
  is lost. Claim is first-come (the UPDATE only lands while
  `password_hash IS NULL`) — claim promptly; until then anyone could
  set the password for an unclaimed name.
- Guests browse everything. Pantry, favorites, done, imported recipes
  and pantry detail are per-account: `/api/state` returns them only to
  the logged-in owner and POST saves only the caller's own profile.
  Ratings/reviews and bake photos stay public on recipe pages.
  Extractor submissions require login and are stamped from the session;
  the queue list shows only your own submissions (finished recipes are
  public). Login failures are rate limited (8/15 min per account+IP,
  25/15 min per IP, IPs stored hashed). Change-password and
  delete-account (password-confirmed) live under Bakers → Settings.
- localStorage (`bakingProfilesV1`) remains the on-device cache;
  logging out clears private fields from the device.
- Without `DATABASE_URL` (local dev) the app falls back to named local
  profiles with no passwords — that mode is not used in production.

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
  photo scan, manual entry. Preview + edit, saved per-baker
  (`imported_recipes` JSONB in Neon when connected), one "Imported" badge,
  full baking mode/read-aloud/assistant support.
- **Photo import (Dec 29, 2026):** drag-and-drop / paste / tap-to-pick up to
  6 pages in reading order, with previews, reorder, rotate, and remove.
  Photos are decoded with EXIF orientation applied and re-rendered before
  reading (color, long edge ≤2048px, for the vision model via
  `/api/import-photo` when `OPENAI_API_KEY` is set; grayscale +
  contrast-stretched + upscaled for on-device tesseract.js OCR otherwise —
  so photo import works with no key). Amounts/times/temperatures are
  transcribed only as shown; unreadable bits are flagged as warnings,
  never invented, and time/yield stay blank when the photo shows none.
  Pantry scan uses the same drop zone and OCR preprocessing.
- **Profile + social (Dec 29, 2026):** profile lists made recipes (seed,
  imported, and extractor recipes alike), a gallery of your bake photos
  tied to recipe/date/rating, and bakers you follow with unfollow.
  Discover leads with a feed of public bakes (ratings/reviews/photos
  only) from followed bakers; follow/unfollow and like live on cookbook
  cards, cookbook pages, and feed items. Private data (pantry, favorites,
  done dates, imported recipes) is never shown for other bakers.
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

## Extractor queue (Dec 26, 2026)
Extractor tab: paste a reel/URL, caption text, and/or photo link + notes.
Submissions land in Neon table `extractor_queue` (created by
`ensureSchema()` in `lib/db.ts`):

| column | meaning |
|---|---|
| `id` | `ex_...` text id |
| `url`, `source_text`, `photo_url`, `notes` | submission payload (any of url/text/photo) |
| `submitted_by_id`, `submitted_by_name` | baker profile (required) |
| `status` | `pending` → `processing` → `done` / `failed` |
| `result_recipe` | JSONB standardized Recipe (same shape as `lib/types.ts`) when done |
| `error` | failure reason when failed |
| `created_at`, `updated_at` | timestamps |

API (`app/api/extractor/route.ts`):
- `GET /api/extractor` → `{ configured, items, recipes }`; done
  `result_recipe`s are merged into the Recipes grid by the client.
  Guests see no queue items, logged-in bakers only their own. With
  header `x-extractor-token: $EXTRACTOR_ADMIN_TOKEN`, `items` is every
  pending row oldest first (cron view); a wrong token returns 401.
- `POST /api/extractor` `{ url?, text?, photoUrl?, notes?, profileId,
  profileName }` → enqueue (profile required, http(s) URLs validated,
  10/hour/IP rate limit, pending duplicates deduped).
- `PATCH /api/extractor` `{ id, status, resultRecipe?, error? }` with
  header `x-extractor-token: $EXTRACTOR_ADMIN_TOKEN` (set in Vercel env;
  without it PATCH returns 503 and the processor must update Neon
  directly).

Processing: Crystal cron `baking-hub-extractor-queue` runs every 3 hours —
fetch pending items, extract a standardized recipe (caption/transcript via
Instagram connector or browser, page scrape via `/api/import` logic incl.
og:image), mark done with `result_recipe` (unique numeric `id`,
`imported: true`, category `techniques` if it is a method not a recipe),
or failed with a reason. Notify Sabrina in main chat only when items were
processed.

## Recipe images (Dec 26, 2026)
Import/extractor scrape the actual recipe image: JSON-LD `image`, then
`og:image` / `twitter:image`, then largest hero `<img>` (srcset-aware),
absolutized; cards credit the source host. Existing recipes backfilled
59/59 from source pages (`node scripts/backfill-images.mjs`, `--force` to
refresh; Instagram CDN URLs are signed and can expire, rerun to refresh).

## Watch discovery + Bake Today + audit pass (Dec 26, 2026)
- **Watch** is a Reels-style snap feed (Discover / Your saves), no overlay
  cards: creator + title + caption bottom-left, right rail (mute, add,
  open, original), "Add this reel to recipe book" with Add / Queued /
  In your book states via the extractor queue. Instagram embeds get an
  autoplay request for the reel in view; Instagram may still require a
  tap inside its player (stated in the UI footnote, no fake playback).
- **Discovery**: Neon table `discover_reels` (shortcode PK, dedupe) +
  `GET/POST /api/discover`. Seed: 50 verified baking reels in
  `lib/discover-seed.json` (from Instagram topic search Dec 26, filtered
  for baking relevance, deduped against the 59 saved recipes); GET merges
  the seed into Neon on read. Daily cron `baking-hub-daily-reel-discovery`
  (~7am America/Los_Angeles) searches fresh themes, appends up to 50 new
  reels to the seed, pushes, and verifies the live count. POST accepts a
  batch directly when `EXTRACTOR_ADMIN_TOKEN` is set in Vercel.
- **Bake Today**: "What do you want to bake?" search aggregating saved
  recipes (techniques excluded, ranked by query/interests/pantry/
  favorites), discovery reels, TheMealDB (free, no key, no ratings), and
  Spoonacular only if `SPOONACULAR_API_KEY` is set (score/likes/time when
  returned). Curated source search links are the web fallback. Browsing
  never extracts; only "Add recipe" posts to the extractor queue.
- **Fresh Ideas images**: ideas previously had no `imageUrl` and rendered
  no photo. `scripts/backfill-ideas.mjs` now extracts each idea's own
  source image (JSON-LD, then og/twitter), verifies it returns an image,
  and the card renders it with credit. 7/10 verified Dec 26; 3 sources
  block fetching (Allrecipes x2) or only offer a book-cover image
  (Hachette) and honestly fall back to the drawn initial.
- **Audit/UI**: dev/setup/status text removed from user-facing UI
  (plain language only), one drawn-SVG icon set, one button system
  (radius/padding/typography, hover/active/disabled/focus, >=40px tap
  targets), custom selects/checkboxes/inputs/file-upload/scrollbars/
  dialogs, method-step badge fully inside its padding with a clean
  cream/rust highlight, labeled Notes section, proper source credit
  (no "Recipe text from mixed"), reviews add/edit/delete (own profile
  only, custom confirm + edit dialog, star picker, photo upload/link,
  persisted with the profile), bake-photo delete (own photos, custom
  confirm).

## Spoonacular rated search (Dec 26, 2026)
Wired into Bake Today, **inactive until `SPOONACULAR_API_KEY` is set**.
When on, Bake Today mixes in Spoonacular dessert results sorted by
popularity, showing their score (0–100 shown as x.x/5), likes, and
ready time. Spoonacular does not return a review count in search
results, so none is shown or invented. Browsing never extracts;
extraction happens only when "Add recipe" is tapped (extractor queue).
`/api/health` reports `spoonacularConfigured`; `/api/bake-today`
reports `sources.spoonacularStatus` (`off` / `on` / `error`).

**Sabrina, to switch it on (free tier is fine):**
1. Go to https://spoonacular.com/food-api and create a free account.
2. Copy the API key from your Spoonacular profile/console.
3. Open Vercel → project `baking-inspiration-board` → Settings →
   Environment Variables.
4. Add `SPOONACULAR_API_KEY` with the key as the value (Production).
5. Redeploy: Deployments → latest → Redeploy. Rated results then
   appear in Bake Today automatically; no code change needed.
The same steps are in the app under Bakers → Settings and help
(plain language; nothing technical in the main UI).

## Pantry use-it-up (Dec 26, 2026)
Pantry items can carry an amount ("half a bag") and a use-by date
(`pantry_items.quantity` / `expires_on`, edited in the Pantry sheet).
"Use it up" suggestions rank recipes by how much of the pantry they
use, weighted toward ingredients expiring within 7 days, and list
what is still missing. Shown in the Pantry sheet (top 6) and as a
strip in Bake Today when something is expiring (top 3).

## PWA install + timer alerts (Dec 26, 2026)
- `public/manifest.webmanifest` (standalone, cream theme), drawn-whisk
  icons (`public/icon.svg` + PNG 192/512/maskable rendered by
  `app/pwa-icon/[size]/route.ts`, so the repo stays text-only).
- `public/sw.js`: offline shell (page, recipe data, icons cached;
  navigations network-first, `/api/*` never cached).
- Install prompt card (Chrome/Android `beforeinstallprompt`; iOS gets
  Share → Add to Home Screen instructions), dismissible.
- Baking-mode timers ask for notification permission on the tap that
  starts a timer and alert through the service worker, so they show
  with the tab in the background; in-page timer + spoken alert are the
  fallback.
- **Closed-app alerts (Dec 28, 2026):** Web Push with VAPID keys in
  Vercel (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` /
  `PUSH_DISPATCH_TOKEN`). Per-device subscriptions + scheduled timer
  alerts in Neon (`push_subscriptions`, `scheduled_pushes`); starting,
  pausing, adjusting, or deleting a timer syncs its schedule. The
  dispatch endpoint self-chains (Hobby cron cannot run per minute) and
  the 5-minute extractor cron sweeps it as backup. Toggle lives in the
  timer footer; iOS needs the installed home-screen app (16.4+).
- **Keep screen on (Dec 28, 2026):** Screen Wake Lock while a recipe
  or baking mode is open or a timer runs, reacquired on tab return,
  toggle in the timer footer and baking mode, plain fallback note on
  unsupported browsers.

## Improvements (Dec 26, 2026)
- **Search everything** (Ctrl/Cmd+K or the header button): one overlay
  searching recipes, techniques, saved + Discover reels, and fresh ideas,
  grouped, arrow keys + Enter, click opens the recipe or reel.
- **Cook mode**: step x/y with percent + progress bar; durations written
  in a step ("25 minutes", "2-3 hours", "30 seconds") are tap-to-start
  timers inline in the step text (also in the recipe page method).
  Ingredient checkboxes mean "I have it"; unchecked items are the grocery
  list (copy/PDF), saved per baker (`checkedIngredients` in
  `baker_extras` JSONB) and restored next visit; first visit seeds from
  the pantry.
- **Slimmer cards**: title + creator · time · difficulty only; hover,
  keyboard focus, first tap, or long-press reveals time / difficulty
  (Easy/Moderate/A project from steps+ingredients) / source, summary,
  and what is still needed. Second tap opens.
- **Watch**: swipe right on the title/thumbnail area (or Save button /
  right-arrow key) saves a reel to the book; swipe left (Skip /
  left-arrow) hides it from Discover (bring-back button included).
  Named reel collections: create in Watch, saves go to the chosen
  collection, per-reel collection picker, collection filter under
  Your saves. Collections + skips persist in `baker_extras`. Note:
  swipes cannot start on Instagram's own player (cross-origin iframe),
  so swipe the title area or use the buttons — tap-to-play unchanged.
- **Pantry scan**: receipt/shelf photo read on-device with tesseract.js
  (lazy-loaded; first scan downloads its reader, a few MB). Parsed lines
  are matched against known recipe ingredients, receipt junk (totals,
  tax, card lines) filtered, and shown as an editable checklist —
  nothing is added until the baker confirms. OCR failure keeps the
  photo and offers type/paste-a-list. Use-by-soon banner now also shows
  on the home page, linking to the pantry's use-it-up picks.
- **Cookbook PDF**: Cookbook button → pick recipes (favorites / made /
  search / all), name the book, download a cream editorial PDF (cover,
  contents, one recipe per page with ingredients, method, source, page
  numbers) via the dependency-free writer in `lib/pdf.ts` (now with
  cover/center/italic/page-break support).
