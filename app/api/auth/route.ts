import { NextResponse } from "next/server";
import { bumpSyncVersionQuery, dbConfigured, ensureSchema, sql } from "@/lib/db";
import {
  clearLoginFailures, clearSessionCookie, createSession, destroySession,
  hashPassword, ipHash, loginRateLimited, recordLoginFailure, sessionBaker,
  verifyPassword, verifyPasswordDummy,
} from "@/lib/auth";
import { isEmailLike, mergeExtras, normalizeEmail, usernameProblem } from "@/lib/account";
import {
  appOrigin, emailConfigured, newResetToken, resetTokenHash,
  RESET_TOKEN_MINUTES, sendPasswordResetEmail, sendVerificationEmail,
  VERIFY_TOKEN_MINUTES,
} from "@/lib/email";
import { jsonError, readJsonBody, serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit } from "@/lib/rate-limit";
import {
  normalizeStars, ratingWorthStoring, safeHttpsUrl,
  validPhotoDataUrl, validateRecipePayload,
} from "@/lib/validate";
import { deleteUnreferencedBlobs } from "@/lib/photo-storage";
import { createHash } from "node:crypto";
import type { Profile } from "@/lib/types";
import { decodeEntitiesDeep } from "@/lib/import-sections";
import { repairProfile } from "@/lib/sanitize";
import { claimCodeValid } from "@/lib/claim-code";
import { csrfOriginOk } from "@/lib/csrf";

export const dynamic = "force-dynamic";

/**
 * Baker accounts.
 * GET  /api/auth -> { configured, me: {id,name}|null }
 *                    (no baker list: usernames are typed, not picked)
 * POST /api/auth { action, ... }
 *   claim            { username, password, snapshot? }  set a password on
 *                    an existing unclaimed profile, keeping all its data.
 *                    `snapshot` is the on-device copy; anything in it that
 *                    the server does not have yet is merged in (union,
 *                    never deletes), so nothing is lost in the move.
 *   register         { username, password, snapshot? }   brand-new account.
 *   login            { username, password }  (profileId still accepted)
 *                    `username` may be the username OR the account
 *                    email. An existing profile with no password yet
 *                    returns 409 { code: "unclaimed" } so the client
 *                    can offer to set one.
 *   logout           {}
 *   set-email        { email, currentPassword }          (session required;
 *                    empty email removes it; password re-checked so a
 *                    borrowed session cannot redirect password resets)
 *   forgot-password  { identifier }  username or email. Always the same
 *                    generic reply (no account enumeration); a reset
 *                    link is emailed only when the account has an
 *                    email and RESEND_API_KEY is configured, and the
 *                    reply says plainly when email is not set up.
 *   reset-password   { token, newPassword }  single-use hashed token,
 *                    60-minute expiry; signs out every device.
 *   change-password  { currentPassword, newPassword }    (session required)
 *   resend-verification {}                               (session required;
 *                    re-sends the verification link to the account email)
 *   delete-account   { password }                        (session required)
 * Passwords are scrypt-hashed (lib/auth.ts); the session cookie is
 * httpOnly. Login failures are rate limited per account + IP.
 */

const clip = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 8)
    return "Use a password of at least 8 characters.";
  if (password.length > 200) return "That password is too long.";
  return null;
}

const json = (body: unknown, status = 200, cookie?: string) => {
  const res = NextResponse.json(body, { status });
  if (cookie) res.headers.set("set-cookie", cookie);
  return res;
};

/** Claiming an existing unclaimed profile is frozen unless the
 *  caller presents a claim code (lib/claim-code: operator code with
 *  expiry + rotation window, or a per-profile hashed code with its
 *  own expiry). Without this, anyone who knew a username could take
 *  the account over by being first to set a password. A successful
 *  claim clears the per-profile code so it cannot be replayed. */

/** Send (or label unavailable) an email-verification link. */
async function startEmailVerification(req: Request, bakerId: string,
    name: string, email: string): Promise<string> {
  if (!emailConfigured()) return "unavailable";
  const q = sql();
  const token = newResetToken();
  await q`UPDATE email_verify_tokens SET used_at = now()
    WHERE baker_id = ${bakerId} AND used_at IS NULL`;
  await q`INSERT INTO email_verify_tokens (token_hash, baker_id, email, expires_at)
    VALUES (${resetTokenHash(token)}, ${bakerId}, ${email},
      now() + (${VERIFY_TOKEN_MINUTES} || ' minutes')::interval)`;
  const sent = await sendVerificationEmail({ to: email, username: name,
    verifyUrl: `${appOrigin(req)}/verify-email?token=${token}` });
  return sent ? "sent" : "unavailable";
}

/** Union-merge an on-device snapshot into the server rows for one baker.
 *  Adds only; existing server rows are never removed or overwritten. */
async function mergeSnapshot(bakerId: string, rawSnap: Partial<Profile> | undefined) {
  // Repair first: a malformed snapshot field must not 500 the
  // claim/register it rode in on (or store a crashing recipe).
  const snap = rawSnap && typeof rawSnap === "object"
    ? repairProfile({ ...rawSnap, id: bakerId })?.profile : undefined;
  if (!snap) return;
  const q = sql();
  const queries: any[] = [];
  for (const ing of (snap.pantry ?? []).slice(0, 500)) {
    if (typeof ing !== "string" || !ing.trim()) continue;
    const meta = snap.pantryMeta?.[ing.trim().toLowerCase()] ?? {};
    queries.push(q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
      VALUES (${bakerId}, ${ing.trim().slice(0, 120)},
        ${/^\d{4}-\d{2}-\d{2}$/.test(meta.expires ?? "") ? meta.expires : null},
        ${(meta.quantity ?? "").slice(0, 60)})
      ON CONFLICT (baker_id, ingredient) DO NOTHING`);
  }
  for (const id of (snap.favs ?? []).slice(0, 2000))
    if (Number.isFinite(id))
      queries.push(q`INSERT INTO favorites VALUES (${bakerId}, ${Number(id)}) ON CONFLICT DO NOTHING`);
  for (const [id, at] of Object.entries(snap.done ?? {}).slice(0, 2000))
    if (/^\d{4}-\d{2}-\d{2}/.test(String(at)))
      queries.push(q`INSERT INTO bakes_done VALUES (${bakerId}, ${Number(id)}, ${String(at).slice(0, 10)}) ON CONFLICT DO NOTHING`);
  for (const [id, r] of Object.entries(snap.ratings ?? {}).slice(0, 2000)) {
    const stars = r ? normalizeStars(r.stars) : undefined;
    const review = String(r?.review ?? "").slice(0, 4000);
    if (stars !== undefined && ratingWorthStoring(stars, review))
      queries.push(q`INSERT INTO ratings (baker_id, recipe_id, stars, review)
        VALUES (${bakerId}, ${Number(id)}, ${stars}, ${review}) ON CONFLICT DO NOTHING`);
  }
  for (const r of (snap.imported ?? []).slice(0, 500)) {
    if (!r || !Number.isFinite(r.id)) continue;
    // Same shape cap as every other recipe write: unknown fields
    // stripped, URLs sanitized, never the raw snapshot object.
    const validated = validateRecipePayload(decodeEntitiesDeep(r));
    if (!validated) continue;
    validated.id = Math.trunc(r.id);
    queries.push(q`INSERT INTO imported_recipes VALUES (${bakerId}, ${validated.id}, ${JSON.stringify(validated)}::jsonb) ON CONFLICT DO NOTHING`);
  }
  for (const [id, urls] of Object.entries(snap.photos ?? {}).slice(0, 500))
    for (const url of (urls ?? []).slice(0, 20))
      if (validPhotoDataUrl(url) || safeHttpsUrl(url))
        queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url)
          SELECT ${bakerId}, ${Number(id)}, ${url}
          WHERE NOT EXISTS (SELECT 1 FROM bake_photos
            WHERE baker_id = ${bakerId} AND recipe_id = ${Number(id)} AND url = ${url})`);
  // The merge changed (or may have changed) server rows outside a
  // profile save: bump the sync version in the same transaction so
  // another tab/device holding the old version merges instead of
  // replacing the merged data away.
  queries.push(bumpSyncVersionQuery(q, bakerId));
  await q.transaction(queries);
}

export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "auth-get:ip", limit: 600, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  if (!dbConfigured())
    return json({ configured: false, me: null, emailConfigured: emailConfigured() });
  try {
    await ensureSchema();
    const me = await sessionBaker(req);
    // `me.email` is the logged-in baker's own email only; emails are
    // never part of the public profile payload (/api/state).
    return json({ configured: true, me, emailConfigured: emailConfigured() });
  } catch {
    return json({ configured: true, me: null, emailConfigured: emailConfigured(),
      error: "Accounts are unavailable right now." }, 500);
  }
}

export async function POST(req: Request) {
  try { return await handlePost(req); }
  catch (e) { return serverError("auth_failed", e, "Accounts are unavailable right now."); }
}

async function handlePost(req: Request) {
  if (!csrfOriginOk(req))
    return json({ error: "That request did not come from Baking Hub." }, 403);
  if (!dbConfigured())
    return json({ configured: false, error: "Accounts are unavailable right now." }, 503);
  const preLimit = await rateLimit(req, {
    bucket: "auth-post:ip", limit: 300, windowSeconds: 3600 });
  if (preLimit.limited) return tooManyRequests(preLimit);
  // Byte-capped body (claim/register may carry an on-device
  // snapshot with photos, hence the generous but finite cap well
  // under the platform edge limit).
  const body = await readJsonBody(req, 3_500_000) as Record<string, any> | null;
  if (!body) return json({ error: "That request was too large or unreadable." }, 413);
  const action = clip(body.action, 40);
  // Abuse caps on every credential-touching action (DB-backed,
  // HMAC-keyed by platform IP). Login/forgot keep their stricter
  // per-account counters below as well.
  const AUTH_LIMITS: Record<string, number> = {
    register: 10, claim: 10, "change-password": 20, "delete-account": 10,
    "set-email": 20, "reset-password": 20, "verify-email": 20,
    "resend-verification": 10,
    "merge-account": 20, login: 120, "forgot-password": 30, logout: 120,
  };
  if (action && AUTH_LIMITS[action]) {
    const limit = await rateLimit(req, {
      bucket: `auth:${action}:ip`, limit: AUTH_LIMITS[action], windowSeconds: 3600,
    });
    if (limit.limited) return tooManyRequests(limit);
  }
  await ensureSchema();
  const q = sql();

  if (action === "logout") {
    await destroySession(req);
    return json({ ok: true }, 200, clearSessionCookie());
  }

  if (action === "claim" || action === "register") {
    const problem = passwordProblem(body.password);
    if (problem) return json({ error: problem }, 400);
    // Hash before any existence check: every outcome (taken name,
    // taken email, unclaimed, success) then costs one scrypt, so
    // timing cannot enumerate which accounts/emails exist. The
    // replies below are likewise generic about WHICH field clashed.
    const preHash = await hashPassword(body.password);
    const cannotUse = () => json({ error:
      "That username or email cannot be used — log in instead, or try another." }, 409);
    // Optional email, for login + password reset. Checked up front so
    // a taken address fails before any account row is created.
    const email = typeof body.email === "string" && body.email.trim()
      ? normalizeEmail(body.email) : null;
    if (typeof body.email === "string" && body.email.trim() && !email)
      return json({ error: "That email address does not look right." }, 400);
    if (email) {
      const taken = await q`SELECT id FROM bakers WHERE lower(email) = ${email} LIMIT 1`;
      if (taken.length) return cannotUse();
    }
    let bakerId: string; let name: string;
    // Register / device-only claim create the row already claimed
    // (password + email in the same insert, under name+email locks)
    // so a race loser leaves no orphan unclaimed account behind and
    // a taken email cannot 500 after the password landed.
    let alreadyClaimed = false;
    if (action === "claim") {
      const profileId = clip(body.profileId, 80);
      const claimName = clip(body.username, 60) ?? clip(body.name, 60)
        ?? clip(body.snapshot?.name, 60);
      if (!profileId && !claimName) return json({ error: "Enter your username first." }, 400);
      let rows = claimName
        ? await q`SELECT id, name, password_hash, claim_code_hash, claim_code_expires_at, created_at FROM bakers
            WHERE lower(name) = ${claimName.toLowerCase()} ORDER BY created_at LIMIT 1`
        : [];
      if (!rows.length && profileId)
        rows = await q`SELECT id, name, password_hash, claim_code_hash, claim_code_expires_at, created_at FROM bakers WHERE id = ${profileId}`;
      if (!rows.length) {
        if (!profileId || !body.snapshot)
          return json({ error: "That profile could not be claimed. Check the "
            + "username and claim code, log in if you already have a "
            + "password, or create a new account instead.",
            code: "claim-code-required" }, 403);
        // Profile exists only on this device (never synced): create the
        // account with the same id and merge the on-device snapshot in.
        // This is a brand-new account, not a claim of server data, so
        // no claim code is needed — but the username must be free.
        name = claimName ?? "Baker";
        const claimNameProblem = usernameProblem(name);
        if (claimNameProblem) return json({ error: claimNameProblem }, 400);
        bakerId = profileId;
        const created = await q.transaction([
          q`SELECT pg_advisory_xact_lock(hashtext(${`baker-name:${name.toLowerCase()}`}))`,
          ...(email ? [q`SELECT pg_advisory_xact_lock(hashtext(${`baker-email:${email}`}))`] : []),
          q`INSERT INTO bakers (id, name, emoji, password_hash, claimed_at, email)
            SELECT ${bakerId}, ${name}, '', ${preHash}, now(), ${email}
            WHERE NOT EXISTS (SELECT 1 FROM bakers
              WHERE lower(name) = ${name.toLowerCase()} OR id = ${bakerId}
                 OR (${email}::text IS NOT NULL AND lower(email) = ${email}))
            RETURNING id`,
        ]);
        if (!(created[created.length - 1] as any[])?.length) return cannotUse();
        alreadyClaimed = true;
      } else {
        // One generic reply for already-claimed, wrong/missing claim
        // code, and (above) no such profile with no snapshot: the
        // claim endpoint must not confirm which usernames exist or
        // whether they are claimed. The claim form already shows
        // the code field, so the owner loses no guidance.
        if (rows[0].password_hash
            || !claimCodeValid(body.claimCode, {
              hash: rows[0].claim_code_hash ?? null,
              expiresAt: rows[0].claim_code_expires_at ?? null,
              createdAt: rows[0].created_at ?? null }))
          return json({ error: "That profile could not be claimed. Check the "
            + "username and claim code, log in if you already have a "
            + "password, or create a new account instead.",
            code: "claim-code-required" }, 403);
        bakerId = rows[0].id; name = rows[0].name;
      }
    } else {
      name = clip(body.username, 60) ?? clip(body.name, 60) ?? "";
      const nameProblem = usernameProblem(name);
      if (nameProblem) return json({ error: nameProblem }, 400);
      bakerId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      // Serialized on the lowercase username + existence check in
      // one transaction (plus the unique index when present), so
      // two racing registrations cannot both take a name. The reply
      // never says whether the existing account is claimed.
      const created = await q.transaction([
        q`SELECT pg_advisory_xact_lock(hashtext(${`baker-name:${name.toLowerCase()}`}))`,
        ...(email ? [q`SELECT pg_advisory_xact_lock(hashtext(${`baker-email:${email}`}))`] : []),
        q`INSERT INTO bakers (id, name, emoji, password_hash, claimed_at, email)
          SELECT ${bakerId}, ${name}, '', ${preHash}, now(), ${email}
          WHERE NOT EXISTS (SELECT 1 FROM bakers
            WHERE lower(name) = ${name.toLowerCase()}
               OR (${email}::text IS NOT NULL AND lower(email) = ${email}))
          RETURNING id`,
      ]);
      if (!(created[created.length - 1] as any[])?.length) return cannotUse();
      alreadyClaimed = true;
    }
    if (!alreadyClaimed) {
      // Existing-profile claim, one atomic step under the email
      // lock: password + email land together, only while still
      // unclaimed, only if the email is not another baker's, and
      // the per-profile claim code is cleared so it cannot replay.
      // Two racing claims (or a claim racing a register for the
      // same email) cannot both win or half-land.
      const claimedTxn = await q.transaction([
        ...(email ? [q`SELECT pg_advisory_xact_lock(hashtext(${`baker-email:${email}`}))`] : []),
        q`UPDATE bakers SET password_hash = ${preHash}, claimed_at = now(),
             email = COALESCE(${email}, email),
             email_verified_at = CASE WHEN ${email}::text IS NOT NULL
               THEN NULL ELSE email_verified_at END,
             claim_code_hash = NULL, claim_code_expires_at = NULL
           WHERE id = ${bakerId} AND password_hash IS NULL
             AND (${email}::text IS NULL OR NOT EXISTS (
               SELECT 1 FROM bakers other
               WHERE other.id <> ${bakerId} AND lower(other.email) = ${email}))
           RETURNING id`,
      ]);
      if (!(claimedTxn[claimedTxn.length - 1] as any[])?.length)
        return cannotUse();
    }
    let emailVerification: string | undefined;
    if (email)
      emailVerification = await startEmailVerification(req, bakerId, name, email);
    await mergeSnapshot(bakerId, body.snapshot);
    return json({ ok: true, emailVerification,
      me: { id: bakerId, name, email, emailVerified: false } },
      200, await createSession(bakerId));
  }

  if (action === "login") {
    const profileId = clip(body.profileId, 80);
    // Username OR email in the same field.
    const identifier = clip(body.username, 254) ?? clip(body.identifier, 254)
      ?? clip(body.email, 254) ?? clip(body.name, 60);
    const byEmail = identifier ? isEmailLike(identifier) : false;
    if ((!profileId && !identifier) || typeof body.password !== "string")
      return json({ error: "Enter your username or email, and your password." }, 400);
    const rateKey = profileId ?? `name:${identifier!.toLowerCase()}`;
    if (await loginRateLimited(req, rateKey))
      return json({ error: "Too many tries — wait 15 minutes and try again." }, 429);
    let rows = identifier
      ? byEmail
        ? await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
            WHERE lower(email) = ${identifier.toLowerCase()} LIMIT 1`
        : await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
            WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`
      : await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers WHERE id = ${profileId}`;
    // Legacy accounts whose USERNAME is an email address (registered
    // before @ was rejected in usernames): the identifier routed to
    // the email column, found nothing, and locked them out. Fall
    // back to the name column before failing.
    if (identifier && byEmail && !rows.length)
      rows = await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
        WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`;
    if (!rows.length) {
      await verifyPasswordDummy(body.password);
      await recordLoginFailure(req, rateKey);
      // Same reply as a wrong password: no account enumeration.
      return json({ error: "That username or email and password did not match. Try again, or create an account." }, 401);
    }
    if (!rows[0].password_hash) {
      // Same reply AND same scrypt cost as a wrong password:
      // whether an account exists or is unclaimed is not public
      // information, in body or in timing. Claiming needs a claim
      // code (see claim action).
      await verifyPasswordDummy(body.password);
      await recordLoginFailure(req, rateKey);
      return json({ error: "That username or email and password did not match. Try again, or create an account." }, 401);
    }
    if (!(await verifyPassword(body.password, rows[0].password_hash))) {
      await recordLoginFailure(req, rateKey);
      return json({ error: "That username or email and password did not match. Try again, or create an account." }, 401);
    }
    await clearLoginFailures(req, rateKey);
    return json({ ok: true,
      me: { id: rows[0].id, name: rows[0].name, email: rows[0].email ?? null, emailVerified: Boolean(rows[0].email_verified_at) } },
      200, await createSession(rows[0].id));
  }

  if (action === "change-password" || action === "delete-account") {
    const me = await sessionBaker(req);
    if (!me) return json({ error: "Log in first." }, 401);
    const rows = await q`SELECT password_hash FROM bakers WHERE id = ${me.id}`;
    const current = action === "change-password" ? body.currentPassword : body.password;
    if (typeof current !== "string" || !(await verifyPassword(current, rows[0]?.password_hash)))
      return json({ error: "Your current password did not match." }, 401);
    if (action === "delete-account") {
      // Collect Blob photos first (including extractor result
      // images); rows cascade on delete, then unreferenced blobs
      // are removed so photos do not outlive the account in public
      // storage.
      const blobRows = await q`
        SELECT url FROM bake_photos WHERE baker_id = ${me.id}
        UNION SELECT photo FROM ratings WHERE baker_id = ${me.id} AND photo IS NOT NULL
        UNION SELECT avatar_url FROM bakers WHERE id = ${me.id} AND avatar_url IS NOT NULL
        UNION SELECT recipe->>'imageUrl' FROM imported_recipes
          WHERE baker_id = ${me.id} AND recipe->>'imageUrl' IS NOT NULL
        UNION SELECT result_recipe->>'imageUrl' FROM extractor_queue
          WHERE submitted_by_id = ${me.id}
            AND result_recipe->>'imageUrl' IS NOT NULL`;
      // Extractor rows carry no FK to bakers, so they (and their
      // followers, and other bakers' marks on those recipes) must
      // go explicitly, in the same transaction as the baker row:
      // a deleted account leaves no queue rows, source text, or
      // dangling favorites/ratings/photos behind.
      const queueRows = await q`
        SELECT id, result_recipe->>'id' AS recipe_id FROM extractor_queue
        WHERE submitted_by_id = ${me.id}`;
      const queueIds = (queueRows as any[]).map((r) => r.id);
      const recipeIds = (queueRows as any[])
        .map((r) => Number(r.recipe_id))
        .filter((n) => Number.isFinite(n) && n > 100000);
      const affected = recipeIds.length ? await q`
        SELECT DISTINCT baker_id FROM (
          SELECT baker_id FROM favorites WHERE recipe_id = ANY(${recipeIds})
          UNION SELECT baker_id FROM bakes_done WHERE recipe_id = ANY(${recipeIds})
          UNION SELECT baker_id FROM ratings WHERE recipe_id = ANY(${recipeIds})
          UNION SELECT baker_id FROM bake_photos WHERE recipe_id = ANY(${recipeIds})
        ) marks WHERE baker_id <> ${me.id}` : [];
      const queries: any[] = [];
      if (recipeIds.length) queries.push(
        q`DELETE FROM favorites WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM bakes_done WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM ratings WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM bake_photos WHERE recipe_id = ANY(${recipeIds})`);
      if (queueIds.length)
        queries.push(q`DELETE FROM extractor_followers
          WHERE queue_id = ANY(${queueIds})`);
      queries.push(
        q`DELETE FROM extractor_followers WHERE baker_id = ${me.id}`,
        q`DELETE FROM extractor_queue WHERE submitted_by_id = ${me.id}`,
        q`DELETE FROM push_subscriptions WHERE baker_id = ${me.id}`,
        // Other bakers lost marks on the deleted recipes: bump
        // their sync versions so stale saves cannot resurrect them.
        ...(affected as any[]).map((r) => bumpSyncVersionQuery(q, r.baker_id)),
        q`DELETE FROM bakers WHERE id = ${me.id}`);
      await q.transaction(queries);
      await deleteUnreferencedBlobs(
        (blobRows as any[]).map((r) => r.url).filter(Boolean));
      return json({ ok: true }, 200, clearSessionCookie());
    }
    const problem = passwordProblem(body.newPassword);
    if (problem) return json({ error: problem }, 400);
    await q`UPDATE bakers SET password_hash = ${await hashPassword(body.newPassword)} WHERE id = ${me.id}`;
    // Sign out every other device; keep this one signed in.
    await q`DELETE FROM baker_sessions WHERE baker_id = ${me.id}`;
    return json({ ok: true }, 200, await createSession(me.id));
  }


  if (action === "set-email") {
    const me = await sessionBaker(req);
    if (!me) return json({ error: "Log in first." }, 401);
    const rows = await q`SELECT password_hash FROM bakers WHERE id = ${me.id}`;
    if (typeof body.currentPassword !== "string"
        || !(await verifyPassword(body.currentPassword, rows[0]?.password_hash)))
      return json({ error: "Your current password did not match." }, 401);
    const raw = typeof body.email === "string" ? body.email.trim() : "";
    const email = raw ? normalizeEmail(raw) : null;
    if (raw && !email)
      return json({ error: "That email address does not look right." }, 400);
    if (email) {
      const taken = await q`SELECT id FROM bakers
        WHERE lower(email) = ${email} AND id <> ${me.id} LIMIT 1`;
      if (taken.length)
        return json({ error: "That email cannot be used here — try another." }, 409);
    }
    const emailTxn = await q.transaction([
      ...(email ? [q`SELECT pg_advisory_xact_lock(hashtext(${`baker-email:${email}`}))`] : []),
      q`UPDATE bakers SET email = ${email}, email_verified_at = NULL
        WHERE id = ${me.id}
          AND (${email}::text IS NULL OR NOT EXISTS (
            SELECT 1 FROM bakers other
            WHERE other.id <> ${me.id} AND lower(other.email) = ${email}))
        RETURNING id`,
    ]);
    if (!(emailTxn[emailTxn.length - 1] as any[])?.length)
      return json({ error: "That email cannot be used here — try another." }, 409);
    // Any reset links sent to the old address stop working, and the
    // new address cannot receive resets until it is verified.
    await q`UPDATE password_reset_tokens SET used_at = now()
      WHERE baker_id = ${me.id} AND used_at IS NULL`;
    const emailVerification = email
      ? await startEmailVerification(req, me.id, me.name, email)
      : undefined;
    return json({ ok: true, email, emailVerified: false,
      emailConfigured: emailConfigured(), emailVerification });
  }

  if (action === "forgot-password") {
    // One generic reply whatever happens, so this cannot be used to
    // check whether a username or email has an account. The only
    // extra fact shared is whether email sending is set up at all.
    const generic = () => json({ ok: true, emailConfigured: emailConfigured(),
      message: emailConfigured()
        ? "If an account matches and has an email on file, a reset link is on its way. "
          + `It works once and expires in ${RESET_TOKEN_MINUTES} minutes.`
        : "Password reset email is not set up yet (the Resend email "
          + "key is missing on the server), so nothing was sent. "
          + "If you can still log in, add an email in settings for next time." });
    const identifier = clip(body.identifier, 254) ?? clip(body.username, 254)
      ?? clip(body.email, 254);
    if (!identifier) return generic();
    const keyHash = createHash("sha256")
      .update(identifier.toLowerCase()).digest("hex").slice(0, 32);
    const ip = ipHash(req);
    const counts = await q`
      SELECT count(*) FILTER (WHERE key_hash = ${keyHash})::int AS per_key,
             count(*) FILTER (WHERE ip_hash = ${ip})::int AS per_ip
      FROM password_reset_attempts
      WHERE attempted_at > now() - interval '1 hour'
        AND (key_hash = ${keyHash} OR ip_hash = ${ip})`;
    await q`INSERT INTO password_reset_attempts (ip_hash, key_hash) VALUES (${ip}, ${keyHash})`;
    await q`DELETE FROM password_reset_attempts WHERE attempted_at < now() - interval '1 day'`;
    if ((counts[0]?.per_key ?? 0) >= 5 || (counts[0]?.per_ip ?? 0) >= 10)
      return generic();
    if (!emailConfigured()) return generic();
    let rows = isEmailLike(identifier)
      ? await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
          WHERE lower(email) = ${identifier.toLowerCase()} LIMIT 1`
      : await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
          WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`;
    if (isEmailLike(identifier) && !rows.length)
      rows = await q`SELECT id, name, email, email_verified_at, password_hash FROM bakers
        WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`;
    const baker = rows[0];
    // Reset links only ever go to a verified address.
    if (baker?.email && baker.email_verified_at && baker.password_hash) {
      const token = newResetToken();
      await q`UPDATE password_reset_tokens SET used_at = now()
        WHERE baker_id = ${baker.id} AND used_at IS NULL`;
      await q`DELETE FROM password_reset_tokens WHERE expires_at <= now()`;
      await q`INSERT INTO password_reset_tokens (token_hash, baker_id, expires_at)
        VALUES (${resetTokenHash(token)}, ${baker.id},
          now() + (${RESET_TOKEN_MINUTES} || ' minutes')::interval)`;
      await sendPasswordResetEmail({ to: baker.email, username: baker.name,
        resetUrl: `${appOrigin(req)}/reset-password?token=${token}` });
    }
    return generic();
  }

  if (action === "reset-password") {
    const problem = passwordProblem(body.newPassword);
    if (problem) return json({ error: problem }, 400);
    const token = clip(body.token, 200);
    if (!token)
      return json({ error: "That reset link is invalid or has expired. Request a new one." }, 400);
    // Single use: the UPDATE only lands on an unused, unexpired token,
    // so two submits of the same link cannot both reset the password.
    const claimed = await q`
      UPDATE password_reset_tokens SET used_at = now()
      WHERE token_hash = ${resetTokenHash(token)}
        AND used_at IS NULL AND expires_at > now()
      RETURNING baker_id`;
    if (!claimed.length)
      return json({ error: "That reset link is invalid or has expired. Request a new one." }, 400);
    const bakerId = claimed[0].baker_id;
    await q`UPDATE bakers SET password_hash = ${await hashPassword(body.newPassword)}
      WHERE id = ${bakerId}`;
    await q`UPDATE password_reset_tokens SET used_at = now()
      WHERE baker_id = ${bakerId} AND used_at IS NULL`;
    // Sign out everywhere; the new password logs back in.
    await q`DELETE FROM baker_sessions WHERE baker_id = ${bakerId}`;
    const who = await q`SELECT name, email FROM bakers WHERE id = ${bakerId}`;
    const keys = [bakerId,
      `name:${String(who[0]?.name ?? "").toLowerCase()}`,
      ...(who[0]?.email ? [`name:${String(who[0].email).toLowerCase()}`] : [])];
    await q`DELETE FROM login_attempts WHERE baker_id = ANY(${keys})`;
    return json({ ok: true });
  }

  if (action === "verify-email") {
    const token = clip(body.token, 200);
    if (!token)
      return json({ error: "That verification link is invalid or has expired." }, 400);
    const claimed = await q`
      UPDATE email_verify_tokens SET used_at = now()
      WHERE token_hash = ${resetTokenHash(token)}
        AND used_at IS NULL AND expires_at > now()
      RETURNING baker_id, email`;
    if (!claimed.length)
      return json({ error: "That verification link is invalid or has expired." }, 400);
    // Only verify if the account still holds that exact address.
    const updated = await q`
      UPDATE bakers SET email_verified_at = now()
      WHERE id = ${claimed[0].baker_id} AND lower(email) = ${claimed[0].email}
      RETURNING id`;
    if (!updated.length)
      return json({ error: "That verification link is invalid or has expired." }, 400);
    return json({ ok: true, emailVerified: true });
  }

  if (action === "resend-verification") {
    const me = await sessionBaker(req);
    if (!me) return json({ error: "Log in first." }, 401);
    if (!me.email)
      return json({ error: "Add an email to your account first." }, 400);
    if (me.emailVerified)
      return json({ ok: true, email: me.email, emailVerified: true,
        emailVerification: "already-verified",
        emailConfigured: emailConfigured() });
    const emailVerification = await startEmailVerification(
      req, me.id, me.name, me.email);
    return json({ ok: true, email: me.email, emailVerified: false,
      emailVerification, emailConfigured: emailConfigured() });
  }

  if (action === "merge-account") {
    // Split identity rescue, server-side: the same baker can hold two
    // accounts ("Sabrina" with the history, "sabrinado" empty). With
    // the other account's password as proof, union-copy its data into
    // the logged-in account. The other account is left intact.
    const me = await sessionBaker(req);
    if (!me) return json({ error: "Log in first." }, 401);
    const username = clip(body.username, 254);
    if (!username || typeof body.password !== "string")
      return json({ error: "Enter the other account's username or email, and its password." }, 400);
    const rateKey = `merge:${username.toLowerCase()}`;
    if (await loginRateLimited(req, rateKey))
      return json({ error: "Too many tries — wait 15 minutes and try again." }, 429);
    let rows = isEmailLike(username)
      ? await q`SELECT id, name, password_hash FROM bakers
          WHERE lower(email) = ${username.toLowerCase()} LIMIT 1`
      : await q`SELECT id, name, password_hash FROM bakers
          WHERE lower(name) = ${username.toLowerCase()} ORDER BY created_at LIMIT 1`;
    if (isEmailLike(username) && !rows.length)
      rows = await q`SELECT id, name, password_hash FROM bakers
        WHERE lower(name) = ${username.toLowerCase()} ORDER BY created_at LIMIT 1`;
    if (!rows.length || rows[0].id === me.id || !rows[0].password_hash) {
      await verifyPasswordDummy(body.password);
      await recordLoginFailure(req, rateKey);
      return json({ error: "That username and password did not match another account." }, 401);
    }
    if (!(await verifyPassword(body.password, rows[0].password_hash))) {
      await recordLoginFailure(req, rateKey);
      return json({ error: "That username and password did not match another account." }, 401);
    }
    await clearLoginFailures(req, rateKey);
    const other = rows[0].id;
    const before = await q`SELECT count(*)::int AS n FROM bakes_done WHERE baker_id = ${me.id}`;
    // Extras (tools, checked ingredients, collections, follows,
    // caption, tombstones) union-merge in JS; everything else in
    // SQL. The old merge copied only the row tables and silently
    // left extras, avatar, queue rows and push subscriptions on
    // the other account.
    const extrasRows = await q`SELECT baker_id, data, sync_version
      FROM baker_extras WHERE baker_id IN (${me.id}, ${other})`;
    const myExtras = extrasRows.find((r: any) => r.baker_id === me.id);
    const otherExtras = extrasRows.find((r: any) => r.baker_id === other);
    const mergedExtras = mergeExtras(myExtras?.data ?? {},
      otherExtras?.data ?? {}, me.id, other);
    const nextVersion = Number(myExtras?.sync_version
      ?? myExtras?.data?.syncVersion ?? 0) + 1;
    mergedExtras.syncVersion = nextVersion;
    mergedExtras.savedAt = new Date().toISOString();
    await q.transaction([
      q`SELECT pg_advisory_xact_lock(hashtext(${`baker-save:${me.id}`}))`,
      // Pantry: fill expiry/quantity gaps, never overwrite mine.
      q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
        SELECT ${me.id}, ingredient, expires_on, quantity FROM pantry_items
        WHERE baker_id = ${other}
        ON CONFLICT (baker_id, ingredient) DO UPDATE SET
          expires_on = COALESCE(pantry_items.expires_on, EXCLUDED.expires_on),
          quantity = CASE WHEN COALESCE(pantry_items.quantity, '') = ''
            THEN EXCLUDED.quantity ELSE pantry_items.quantity END`,
      q`INSERT INTO favorites SELECT ${me.id}, recipe_id FROM favorites
        WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      // Done: keep the earliest date either account recorded.
      q`INSERT INTO bakes_done SELECT ${me.id}, recipe_id, done_at FROM bakes_done
        WHERE baker_id = ${other}
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET
          done_at = LEAST(bakes_done.done_at, EXCLUDED.done_at)`,
      // Ratings: fill stars/review/photo gaps from the other side.
      q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        SELECT ${me.id}, recipe_id, stars, review, photo FROM ratings
        WHERE baker_id = ${other}
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET
          stars = COALESCE(ratings.stars, EXCLUDED.stars),
          review = CASE WHEN COALESCE(ratings.review, '') = ''
            THEN EXCLUDED.review ELSE ratings.review END,
          photo = COALESCE(ratings.photo, EXCLUDED.photo)`,
      q`INSERT INTO imported_recipes SELECT ${me.id}, recipe_id, recipe
        FROM imported_recipes WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`INSERT INTO bake_photos (baker_id, recipe_id, url)
        SELECT ${me.id}, recipe_id, url FROM bake_photos src
        WHERE src.baker_id = ${other} AND NOT EXISTS (
          SELECT 1 FROM bake_photos dst WHERE dst.baker_id = ${me.id}
            AND dst.recipe_id = src.recipe_id AND dst.url = src.url)`,
      // Avatar: only when I have none.
      q`UPDATE bakers SET avatar_url = (SELECT avatar_url FROM bakers
          WHERE id = ${other})
        WHERE id = ${me.id} AND avatar_url IS NULL`,
      // Queue: my other account's submissions/follows become mine,
      // so pending extractions land in this book and notify me.
      q`UPDATE extractor_queue SET submitted_by_id = ${me.id},
          submitted_by_name = ${me.name}
        WHERE submitted_by_id = ${other}`,
      q`INSERT INTO extractor_followers (queue_id, baker_id)
        SELECT queue_id, ${me.id} FROM extractor_followers
        WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`DELETE FROM extractor_followers WHERE baker_id = ${other}`,
      q`UPDATE push_subscriptions SET baker_id = ${me.id}
        WHERE baker_id = ${other}`,
      // Extras + sync bump in the same transaction, so other
      // tabs/devices merge instead of replacing the merge away.
      q`INSERT INTO baker_extras (baker_id, data, sync_version)
        VALUES (${me.id}, ${JSON.stringify(mergedExtras)}::jsonb, ${nextVersion})
        ON CONFLICT (baker_id) DO UPDATE SET
          data = EXCLUDED.data, sync_version = EXCLUDED.sync_version`,
    ]);
    const after = await q`SELECT count(*)::int AS n FROM bakes_done WHERE baker_id = ${me.id}`;
    return json({ ok: true, mergedFrom: rows[0].name,
      bakesBefore: before[0].n, bakesAfter: after[0].n });
  }

  return json({ error: "Unknown action." }, 400);
}
