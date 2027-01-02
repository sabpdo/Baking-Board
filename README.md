# Baking Hub

**Every recipe I saved from Reels and the web, turned into a cookbook I can actually bake from**

[![Live site](https://img.shields.io/badge/Live-baking--inspiration--board.vercel.app-black?style=for-the-badge&logo=vercel)](https://baking-inspiration-board.vercel.app)
[![Next.js](https://img.shields.io/badge/Next.js-15-black?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![Neon](https://img.shields.io/badge/Neon-Postgres-green?style=for-the-badge&logo=postgresql)](https://neon.tech/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)

![Baking Hub](https://baking-inspiration-board.vercel.app/opengraph-image)

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Project Structure](#project-structure)
- [Development](#development)
- [Deployment](#deployment)
- [How It Works](#how-it-works)
- [Accounts and Privacy](#accounts-and-privacy)
- [Extractor Queue](#extractor-queue)
- [Honest Limits](#honest-limits)

---

## Overview

I save baking recipes everywhere — Instagram Reels, TikToks, blog posts, photos of cookbook pages — and then can never find them when I want to bake. Baking Hub is the fix: one recipe book that imports from all of those places, standardizes each recipe into ingredients and steps, and checks it against what is already in my pantry.

The design is a recipe card come to life: butter yellow and tomato red, serif headlines, thin rules, and hand-drawn SVG baking icons. It is built to be used with floury hands — big tap targets, a step-by-step cook mode that keeps the screen awake, timers parsed straight out of the method text, and alerts that arrive even when the app is closed.

Live at [baking-inspiration-board.vercel.app](https://baking-inspiration-board.vercel.app) (the repo and URL keep the original name; the display name is Baking Hub). Guests can browse everything; baker accounts add a private pantry and a public cookbook (favorites and uploaded recipes, visible in Discover).

### Key Capabilities

- **Import from anywhere**: Reel, TikTok, link, photo or PDF scan, or pasted caption text
- **Extractor queue**: drop a link in and a standardized recipe comes back, no manual typing
- **Cook mode**: step-by-step baking with a scaler, inline timers, read-aloud, and wake lock
- **Pantry-aware**: every recipe shows what you have and what you still need to get
- **Bake Today**: search your book, discovery reels, and rated recipe sources in one place
- **Discover bakers**: follow other bakers, see their public bakes, and browse their cookbooks

---

## Features

### Finding and Saving Recipes

- **Import tab**: URL (JSON-LD/OpenGraph extraction), pasted caption or text, photo/PDF scan (up to 6 pages, reorder and rotate before reading), or manual entry — always with a preview you can edit before saving
- **Photo import**: pages are decoded with EXIF orientation applied; a vision model reads them when an API key is configured, otherwise on-device OCR (tesseract.js) does, so photo import works with no key. Amounts, times, and temperatures are transcribed only as shown — unreadable bits are flagged as warnings, never invented
- **Watch**: a Reels-style snap feed of discovery reels; swipe or tap to save one to your book through the extractor queue, with named collections for your saves
- **Discover**: a feed of public bakes (ratings, reviews, photos) from bakers you follow, plus baker profiles with their cookbooks, made recipes, and bake-photo gallery — follow and like from cards, cookbook pages, and feed items
- **Bake Today**: "What do you want to bake?" search across your saved recipes (ranked by query, interests, pantry, and favorites), discovery reels, TheMealDB, and Spoonacular rated results when configured. Browsing never extracts; only "Add recipe" queues an extraction
- **Search everything**: Ctrl/Cmd+K overlay searching recipes, techniques, saved and Discover reels, and fresh ideas, with keyboard navigation
- **Versions**: recipes group into version cards only when their titles name the exact same item — same words, any order — so a pumpkin muffin and a pumpkin cookie never collapse into one card
- **Tools and pans**: special equipment is extracted only from what the source actually says (a JSON-LD `tool` field, an Equipment section, or a pan named in the method); ordinary bowls, whisks, saucepans and parchment are not listed, and the section stays hidden when nothing is found. Recipes saved before extraction derive their tools from the method text, so the check covers the whole book

### Baking

- **Recipe view**: NYT Cooking-style layout with a 1/2x to 3x scaler, ingredient checkboxes ("I have it"), and the unchecked remainder as a copyable grocery list
- **Cook mode**: step x of y with a progress bar, current step highlighted, read-aloud with pause/resume and speed, and Screen Wake Lock so the phone does not sleep mid-bake
- **Timers**: durations written in a step ("25 minutes", "2-3 hours") are tap-to-start inline timers; multiple named timers run at once in a draggable, resizable overlay
- **Closed-app alerts**: Web Push timer alerts that arrive with the app closed (iOS needs the installed home-screen app), with in-page and spoken alerts as fallback
- **Pantry**: per-baker pantry with amounts and use-by dates, need-to-get lists per recipe (prep notes like "room temperature" stripped), receipt/shelf photo scanning read on-device, and "use it up" suggestions weighted toward ingredients expiring within 7 days. The pantry also tracks tools and pans you own: each recipe marks its special tools have/missing (synonyms and sizes understood — a loaf tin satisfies a loaf pan), missing tools join the grocery list under "Tools to get", and cards flag "Needs …" once you track any tools
- **Your book**: favorites, done checkbox with count, star ratings and reviews, bake-photo uploads, and a printable cookbook PDF (cover, contents, one recipe per page) built by a dependency-free PDF writer
- **Installable PWA**: standalone manifest, offline shell via service worker, install prompt on Chrome/Android and Share-sheet instructions on iOS

### Accounts

- **Baker accounts**: username and password, with guests free to browse everything; an optional email (set at signup or in settings) also works for login and password resets — reset links are single-use, expire in 60 minutes, and are emailed via Resend when configured. Usernames may not contain `@` (that is the email field's job); legacy accounts whose username is an email address still log in by it. Merging another account (password-proved) unions everything: pantry, favorites, done dates, ratings, uploads, photos, tools, checked ingredients, reel collections/skips, follows/likes, caption, avatar, extractor queue rows, and push subscriptions
- **Public cookbook, private pantry**: favorites, uploaded recipes, ratings, reviews, bake photos, caption, and follows are public (that is what Discover cookbooks are); pantry, done dates, checked ingredients, collections, and email are visible only to their owner. The settings screen says this plainly
- **Claim in place**: existing named profiles are claimed by setting a password, keeping all their data

---

## Tech Stack

### Frontend

- **Framework**: Next.js 15 (App Router)
- **Language**: TypeScript
- **UI**: React 19, hand-written CSS, drawn SVG icon set
- **On-device reading**: tesseract.js OCR and pdfjs-dist for photo/PDF import, Three.js for ambient line-drawn icons

### Backend and Services

- **API**: Next.js API routes under `app/api/*`
- **Database**: Neon Postgres via `@neondatabase/serverless` (activates when `DATABASE_URL` exists)
- **Storage**: Vercel Blob for bake photos
- **Push**: Web Push with VAPID keys for closed-app timer alerts
- **Optional AI**: OpenAI (text cleanup, vision photo import, transcription, read-aloud) or Anthropic for text; without a key the app runs in a clearly labeled local recipe mode
- **Hosting**: Vercel

Seed data lives in `public/data-a.json` + `public/data-b.json` — the original saved recipes and fresh ideas exported from the board this app grew out of. The pre-Next.js vanilla version is preserved in `legacy-vanilla/`.

---

## Prerequisites

- **Node.js**: v18 or higher
- **npm**: package manager
- **Neon account**: for accounts, pantry, and the extractor queue (optional locally — without `DATABASE_URL` the app falls back to named local profiles with no passwords; that mode is not used in production)

---

## Getting Started

### 1. Clone the Repository

```bash
git clone https://github.com/sabpdo/Baking-Board.git
cd Baking-Board
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Set Up Environment Variables

Create a `.env.local` file with the variables you need (see below). Everything degrades honestly: no database means local profiles, no AI key means local recipe mode, no Spoonacular key means Bake Today uses the other sources.

### 4. Run the Development Server

```bash
npm run dev
```

The app will be available at `http://localhost:3000`.

---

## Environment Variables

Names only — real values live in Vercel, never in this repo or in chat.

| Variable | Description | Required |
|----------|-------------|----------|
| `DATABASE_URL` | Neon Postgres connection string (fallbacks: `POSTGRES_URL`, `DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`, `POSTGRES_PRISMA_URL`) | For accounts, pantry, queue |
| `OPENAI_API_KEY` | Text cleanup, vision photo import, transcription, TTS | Optional |
| `OPENAI_MODEL` | OpenAI model override (default `gpt-4o-mini`) | Optional |
| `ANTHROPIC_API_KEY` | Alternative text model | Optional |
| `ANTHROPIC_MODEL` | Anthropic model override | Optional |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob storage for bake/profile photos (without it photos fall back to data URLs and the save ack says so) | For photo hosting |
| `BAKING_CLAIM_CODE` | Operator claim code for claiming an existing unclaimed profile (legacy alias `CLAIM_CODE`) | For profile claiming |
| `BAKING_CLAIM_CODE_EXPIRES_AT` | ISO date the operator claim code stops working — always set this | With claim code |
| `BAKING_CLAIM_CODE_PREVIOUS` + `BAKING_CLAIM_CODE_PREVIOUS_EXPIRES_AT` | Previous claim code accepted until its expiry during rotation | Rotation window |
| `RATE_LIMIT_HMAC_SECRET` | HMAC key for hashed rate-limit keys | Optional |
| `SPOONACULAR_API_KEY` | Rated recipe results in Bake Today | Optional |
| `EXTRACTOR_ADMIN_TOKEN` | Authorizes the extractor queue processor | For queue processing |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push timer alerts | For closed-app alerts |
| `PUSH_DISPATCH_TOKEN` | Authorizes the push dispatch endpoint | For closed-app alerts |
| `CRON_SECRET` | Authorizes scheduled jobs | For cron endpoints |
| `RESEND_API_KEY` | Sends password-reset email via Resend | For forgot-password email |
| `EMAIL_FROM` | Reset email sender, e.g. `Baking Hub <hello@yourdomain.com>` (verified domain; defaults to Resend's onboarding sender, which only delivers to the Resend account owner) | With `RESEND_API_KEY` |
| `APP_URL` | Public origin used in reset links (falls back to Vercel's production URL) | Optional |

`/api/health` answers the public with `{ ok }` only. The detailed
operator view (which optional services are configured, as booleans
only — `emailConfigured`, `aiConfigured` / `ttsConfigured`,
`claimConfigured`, `claimCodeExpiryMissing`, `pushConfigured`,
`extractorConfigured`, `blobConfigured`,
`databaseConfigured`/`databaseReachable`, a plain-language
`blockers` list, and extractor queue depth) requires the
`x-extractor-token` admin header; a wrong token gets 401. The UI
does not read health: reset-email state comes from `/api/auth`, and
the UI labels reset as not set up until `RESEND_API_KEY` is set.
Nothing is dressed up as working when it is not.

Claim-code rotation: set `BAKING_CLAIM_CODE_PREVIOUS` to the old code with a
near `BAKING_CLAIM_CODE_PREVIOUS_EXPIRES_AT`, set the new
`BAKING_CLAIM_CODE` + `BAKING_CLAIM_CODE_EXPIRES_AT`, redeploy. Per-profile
codes are stored as a SHA-256 hash with `claim_code_expires_at` on the baker
row and are cleared on a successful claim; a hash with no expiry does not
work.

CI: `.github/workflows/ci.yml` (lint + tests + build on push/PR) is in the
source tree; the GitHub App used for snapshot pushes lacks the workflows
permission, so that one file needs a manual push by the repo owner.

---

## Project Structure

```
Baking-Board/
├── app/
│   ├── page.tsx          # Main app shell: book, Watch, import, accounts
│   ├── page-helpers.ts   # Pure guards/formatters/filters (split from page)
│   ├── ui-shared.tsx     # Icons, dialogs, stars, safe image, welcome
│   ├── discover-panel.tsx # Discover cookbooks panel
│   ├── watch-panel.tsx   # Watch discovery feed (split from page)
│   ├── mobile.css / dark.css # Phone layout + dark mode (split from globals.css)
│   ├── bake-today-panel.tsx # Bake Today panel (POST body, never URL)
│   ├── search-cookbook.tsx # Global search + print cookbook sheet
│   ├── recipes/[id]/     # Static server-rendered recipe pages (SEO)
│   ├── TimerSystem.tsx   # Draggable timer overlay and alerts
│   ├── BakingIcons.tsx   # Drawn SVG icon set
│   ├── keepAwake.ts      # Screen Wake Lock while baking
│   ├── pushClient.ts     # Web Push subscription handling
│   ├── photo-client.ts   # Photo import preparation (EXIF, resize)
│   ├── pdf-client.ts     # PDF page rendering for import
│   └── api/              # Import, extractor, state, auth, push routes
├── lib/
│   ├── db.ts             # Neon layer and schema
│   ├── auth.ts           # Password hashing and sessions
│   ├── types.ts          # Recipe shape
│   ├── versions.ts       # Exact-item version grouping
│   ├── recipe-tools.ts   # Tools and pans extraction
│   ├── ingredients.ts    # Ingredient parsing and pantry matching
│   ├── step-ingredients.ts # Per-step ingredient matching
│   ├── discover.ts       # Discovery reels
│   ├── reel-caption.ts   # Reel caption/title hygiene (never fabricated)
│   ├── ai-guard.ts       # Amounts/times/temps must come from the source
│   ├── source-rating.ts  # Rating only from the page's Recipe node
│   └── pdf.ts            # Dependency-free cookbook PDF writer
├── public/
│   ├── data-a.json / data-b.json  # Seed recipes and fresh ideas (split payload)
│   ├── manifest.webmanifest
│   └── sw.js             # Service worker (offline shell, push)
├── scripts/              # Image backfill scripts
└── legacy-vanilla/       # Original vanilla version, preserved
```

---

## Development

```bash
npm run dev        # development server
npm run build      # production build
npm start          # production server
npm run typecheck  # TypeScript check
npm test           # unit tests (ingredients, versions, tools, import checks)
npm run lint       # typecheck + repo invariants (rate limits, capped bodies, pinned OCR)
BASE_URL=https://baking-inspiration-board.vercel.app npm run smoke
                   # guest-state API/e2e smoke: health ok-only, import 401,
                   # CSP/headers, self-hosted OCR asset, robots/sitemap/OG
```

---

## Deployment

Repo `sabpdo/Baking-Board`, branch `main`. Vercel auto-deploys on push to `main`. Set the environment variables above in Vercel (Production) and redeploy after changing them. Scheduled work (extractor queue processing, daily reel discovery, push dispatch sweeps) runs outside the web app and talks to it through the token-authorized API routes.

---

## How It Works

### Import and Extraction

A pasted link is read for structured recipe data first (JSON-LD, then OpenGraph, then the largest hero image, srcset-aware), with the source host credited on the card. Reels and pages that cannot be read directly go to the extractor queue instead: the submission is stored, a processor extracts a standardized recipe from the caption, transcript, or page, and the finished recipe merges into the book. Recipe images are the source's actual image, rehosted so signed CDN URLs cannot expire underneath the cards.

### Never Invented

The importer transcribes only what the source shows. Missing amounts, times, and temperatures stay blank or are flagged as warnings; review counts are shown only when a source returns them (from its Recipe structured data, never an organization/product rating on the same page); tools and pans appear only when the source names them. The AI assistant, photo import, and extractor completion all run the same amount guard (`lib/ai-guard.ts`): mixed fractions, spelled-out numbers, and °F/°C are compared by value and scale, so a converted or guessed amount is rejected or flagged, never presented as the source's. A recipe with a gap is more useful than a recipe with a confident guess.

### Cook Mode

Steps carry their ingredients and their timers with them: durations in the text become tappable timers, ingredient checkboxes double as the grocery list, and read-aloud follows the current step. Wake Lock keeps the screen on while a recipe is open or a timer runs, and Web Push covers the case where the phone goes back in a pocket.

---

## Accounts and Privacy

- Passwords are scrypt-hashed with a per-account salt (`lib/auth.ts`, node:crypto) — never plaintext
- Sessions are random tokens in an httpOnly `baking_session` cookie (SameSite=Lax, Secure in production, 30 days); only the token's SHA-256 hash is stored
- Existing named profiles are claimed in place with a claim code (the field is always shown in claim mode; codes expire and rotate — see Environment Variables): the same row keeps its pantry, favorites, done list, ratings, reviews, photos, and imported recipes
- `/api/state` returns the public cookbook fields (favorites, uploaded recipes, ratings/reviews, bake photos, caption, follows) for every baker, and private fields (pantry, done dates, checked ingredients, collections) only to the logged-in owner; it saves only the caller's own profile. This matches the settings-screen disclosure — favorites and uploads are public by design, not private
- Extractor submissions require login and are stamped from the session; the queue list shows only your own submissions
- Login failures are rate limited (per account+IP and per IP, IPs stored hashed)
- Change-password and delete-account (password-confirmed) live under Bakers, Settings
- localStorage remains the on-device cache; logging out clears private fields from the device

---

## Extractor Queue

Submissions land in the Neon table `extractor_queue` (created by `ensureSchema()` in `lib/db.ts`) with the submitted URL, text, photo link, and notes, the submitting baker, a `pending` to `processing` to `done`/`failed` status, and the standardized `result_recipe` JSON when done.

API (`app/api/extractor/route.ts`):

- `GET /api/extractor` returns configuration, queue items, and finished recipes. Guests see no queue items; logged-in bakers see only their own. With the `x-extractor-token` header set to `EXTRACTOR_ADMIN_TOKEN`, it returns every pending row oldest first (the processor view); a wrong token returns 401
- `POST /api/extractor` enqueues a submission (login required, http(s) URLs validated, rate limited). Dedupe is enforced by a partial unique index on `canonical_url` for pending/processing/done rows: racing submissions of the same link produce one row, and the loser becomes a follower notified when it finishes
- Poison rows stop: at most 5 processor claims with exponential backoff (10m, 20m, 40m, 80m) between attempts, then `failed` until a baker manually retries from their queue (manual retry resets attempts). The processor runs every 10 minutes
- Deep link: `/?queue=<encoded reel/recipe URL>&source=sabjen` queues that link once on load when logged in (toast says queued or already queued/in the book, params stripped); guests get the login sheet and it queues right after login. No secret — the session cookie is the only credential
- `PATCH /api/extractor` updates status and result, token-authorized; without the token configured it returns 503

A scheduled processor fetches pending items, extracts the recipe, and marks each done with its result or failed with a reason.

Component segmentation (reels, TikTok, and blocked links alike): when the source groups a recipe into parts (cake / soak / frosting, dough / filling), the processor must preserve that grouping in `result_recipe` exactly as the link importer does — tag each `ingredientsDetail` row with its `component`, and prefix the first method step of each part with its heading (`For the frosting: beat…`, `Assembling the cake: stack…`) so ingredients and method render in matching component boxes. Never invent a component the source did not name. As a safety net, `lib/extractor-recipe.ts` normalizes caption-style headings (standalone heading lines, bare `Frosting:` prefixes, `For the frosting, …` comma form) into that canonical form on both write (PATCH) and read (GET), so already-extracted recipes segment too.

---

## Honest Limits

- Instagram embeds may still require a tap inside Instagram's own player; the UI says so rather than faking playback, and swipes cannot start on the cross-origin player itself
- Without an AI key there is no fake AI: the app labels itself "Local recipe mode" and answers from recipe data only
- Without `RESEND_API_KEY` password-reset email cannot be sent; the UI and the operator health view say so plainly instead of claiming a link is on its way
- Scaling never invents amounts: package sizes are per package ("1 (14 oz) can" at 2x is "2 (14 oz) cans"), per-piece amounts stay put, ranges scale at both ends, and anything without an exact scalable amount is left as written with a visible "not scaled" note
- Spoonacular search does not return review counts, so none are shown or invented
- Closed-app timer alerts need Web Push support; on iOS that means the installed home-screen app (16.4+)
- Meal planning, cook-together sharing, and grocery delivery handoff are roadmap, not built
