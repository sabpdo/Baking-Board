import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import {
  clearLoginFailures, clearSessionCookie, createSession, destroySession,
  hashPassword, ipHash, loginRateLimited, recordLoginFailure, sessionBaker,
  verifyPassword,
} from "@/lib/auth";
import { isEmailLike, normalizeEmail } from "@/lib/account";
import {
  appOrigin, emailConfigured, newResetToken, resetTokenHash,
  RESET_TOKEN_MINUTES, sendPasswordResetEmail,
} from "@/lib/email";
import { createHash } from "node:crypto";
import type { Profile } from "@/lib/types";
import { decodeEntitiesDeep } from "@/lib/import-sections";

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

/** Union-merge an on-device snapshot into the server rows for one baker.
 *  Adds only; existing server rows are never removed or overwritten. */
async function mergeSnapshot(bakerId: string, snap: Partial<Profile> | undefined) {
  if (!snap || typeof snap !== "object") return;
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
  for (const [id, r] of Object.entries(snap.ratings ?? {}).slice(0, 2000))
    if (r && r.stars >= 1 && r.stars <= 5)
      queries.push(q`INSERT INTO ratings VALUES (${bakerId}, ${Number(id)}, ${Math.round(r.stars)}, ${String(r.review ?? "").slice(0, 4000)}) ON CONFLICT DO NOTHING`);
  for (const r of (snap.imported ?? []).slice(0, 500))
    if (r && Number.isFinite(r.id) && r.title)
      queries.push(q`INSERT INTO imported_recipes VALUES (${bakerId}, ${r.id}, ${JSON.stringify(decodeEntitiesDeep(r))}::jsonb) ON CONFLICT DO NOTHING`);
  for (const [id, urls] of Object.entries(snap.photos ?? {}).slice(0, 500))
    for (const url of (urls ?? []).slice(0, 20))
      if (typeof url === "string" && url.length < 2_000_000)
        queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url)
          SELECT ${bakerId}, ${Number(id)}, ${url}
          WHERE NOT EXISTS (SELECT 1 FROM bake_photos
            WHERE baker_id = ${bakerId} AND recipe_id = ${Number(id)} AND url = ${url})`);
  if (queries.length) await q.transaction(queries);
}

export async function GET(req: Request) {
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
  if (!dbConfigured())
    return json({ configured: false, error: "Accounts are unavailable right now." }, 503);
  const body = await req.json().catch(() => ({}));
  const action = clip(body.action, 40);
  await ensureSchema();
  const q = sql();

  if (action === "logout") {
    await destroySession(req);
    return json({ ok: true }, 200, clearSessionCookie());
  }

  if (action === "claim" || action === "register") {
    const problem = passwordProblem(body.password);
    if (problem) return json({ error: problem }, 400);
    // Optional email, for login + password reset. Checked up front so
    // a taken address fails before any account row is created.
    const email = typeof body.email === "string" && body.email.trim()
      ? normalizeEmail(body.email) : null;
    if (typeof body.email === "string" && body.email.trim() && !email)
      return json({ error: "That email address does not look right." }, 400);
    if (email) {
      const taken = await q`SELECT id FROM bakers WHERE lower(email) = ${email} LIMIT 1`;
      if (taken.length)
        return json({ error: "That email is already on an account — log in with it instead." }, 409);
    }
    let bakerId: string; let name: string;
    if (action === "claim") {
      const profileId = clip(body.profileId, 80);
      const claimName = clip(body.username, 60) ?? clip(body.name, 60)
        ?? clip(body.snapshot?.name, 60);
      if (!profileId && !claimName) return json({ error: "Enter your username first." }, 400);
      let rows = claimName
        ? await q`SELECT id, name, password_hash FROM bakers
            WHERE lower(name) = ${claimName.toLowerCase()} ORDER BY created_at LIMIT 1`
        : [];
      if (!rows.length && profileId)
        rows = await q`SELECT id, name, password_hash FROM bakers WHERE id = ${profileId}`;
      if (!rows.length) {
        if (!profileId || !body.snapshot)
          return json({ error: "No account with that username — create one instead." }, 404);
        // Profile exists only on this device (never synced): create the
        // account with the same id and merge the on-device snapshot in.
        name = claimName ?? "Baker";
        bakerId = profileId;
        await q`INSERT INTO bakers (id, name, emoji) VALUES (${bakerId}, ${name}, '')`;
      } else {
        if (rows[0].password_hash)
          return json({ error: "That account already has a password — log in instead." }, 409);
        bakerId = rows[0].id; name = rows[0].name;
      }
    } else {
      name = clip(body.username, 60) ?? clip(body.name, 60) ?? "";
      if (!name) return json({ error: "Choose a username." }, 400);
      const dupe = await q`SELECT id, password_hash FROM bakers WHERE lower(name) = ${name.toLowerCase()}`;
      if (dupe.length)
        return json({ error: dupe[0].password_hash
          ? "That username is taken — log in instead."
          : "That username already exists without a password — log in to set one." }, 409);
      bakerId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      await q`INSERT INTO bakers (id, name, emoji) VALUES (${bakerId}, ${name}, '')`;
    }
    const hash = await hashPassword(body.password);
    // Claim is a one-time, first-come step: the UPDATE only lands while
    // password_hash is still NULL, so two racing claims cannot both win.
    const claimed = await q`
      UPDATE bakers SET password_hash = ${hash}, claimed_at = now()
      WHERE id = ${bakerId} AND password_hash IS NULL RETURNING id`;
    if (!claimed.length)
      return json({ error: "That account already has a password — log in instead." }, 409);
    if (email) await q`UPDATE bakers SET email = ${email} WHERE id = ${bakerId}`;
    await mergeSnapshot(bakerId, body.snapshot);
    return json({ ok: true, me: { id: bakerId, name, email } }, 200, await createSession(bakerId));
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
    const rows = identifier
      ? byEmail
        ? await q`SELECT id, name, email, password_hash FROM bakers
            WHERE lower(email) = ${identifier.toLowerCase()} LIMIT 1`
        : await q`SELECT id, name, email, password_hash FROM bakers
            WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`
      : await q`SELECT id, name, email, password_hash FROM bakers WHERE id = ${profileId}`;
    if (!rows.length) {
      await recordLoginFailure(req, rateKey);
      return json({ error: byEmail
        ? "That email and password did not match. Try again, or use your username."
        : "No account with that username — check the spelling, or create an account." }, 401);
    }
    if (!rows[0].password_hash)
      return json({ code: "unclaimed",
        error: "That account has no password yet — set one to claim it." }, 409);
    if (!(await verifyPassword(body.password, rows[0].password_hash))) {
      await recordLoginFailure(req, rateKey);
      return json({ error: "That password did not match. Try again." }, 401);
    }
    await clearLoginFailures(req, rateKey);
    return json({ ok: true,
      me: { id: rows[0].id, name: rows[0].name, email: rows[0].email ?? null } },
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
      await q`DELETE FROM bakers WHERE id = ${me.id}`;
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
        return json({ error: "That email is already on another account." }, 409);
    }
    await q`UPDATE bakers SET email = ${email} WHERE id = ${me.id}`;
    // Any reset links sent to the old address stop working.
    await q`UPDATE password_reset_tokens SET used_at = now()
      WHERE baker_id = ${me.id} AND used_at IS NULL`;
    return json({ ok: true, email });
  }

  if (action === "forgot-password") {
    // One generic reply whatever happens, so this cannot be used to
    // check whether a username or email has an account. The only
    // extra fact shared is whether email sending is set up at all.
    const generic = () => json({ ok: true, emailConfigured: emailConfigured(),
      message: emailConfigured()
        ? "If an account matches and has an email on file, a reset link is on its way. "
          + `It works once and expires in ${RESET_TOKEN_MINUTES} minutes.`
        : "Password reset email is not set up yet, so nothing was sent. "
          + "Log in and add an email in settings, or ask the site owner to set RESEND_API_KEY." });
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
    const rows = isEmailLike(identifier)
      ? await q`SELECT id, name, email, password_hash FROM bakers
          WHERE lower(email) = ${identifier.toLowerCase()} LIMIT 1`
      : await q`SELECT id, name, email, password_hash FROM bakers
          WHERE lower(name) = ${identifier.toLowerCase()} ORDER BY created_at LIMIT 1`;
    const baker = rows[0];
    if (baker?.email && baker.password_hash) {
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

  if (action === "merge-account") {
    // Split identity rescue, server-side: the same baker can hold two
    // accounts ("Sabrina" with the history, "sabrinado" empty). With
    // the other account's password as proof, union-copy its data into
    // the logged-in account. The other account is left intact.
    const me = await sessionBaker(req);
    if (!me) return json({ error: "Log in first." }, 401);
    const username = clip(body.username, 60);
    if (!username || typeof body.password !== "string")
      return json({ error: "Enter the other account's username and password." }, 400);
    const rateKey = `merge:${username.toLowerCase()}`;
    if (await loginRateLimited(req, rateKey))
      return json({ error: "Too many tries — wait 15 minutes and try again." }, 429);
    const rows = await q`SELECT id, name, password_hash FROM bakers
      WHERE lower(name) = ${username.toLowerCase()} ORDER BY created_at LIMIT 1`;
    if (!rows.length || rows[0].id === me.id || !rows[0].password_hash
        || !(await verifyPassword(body.password, rows[0].password_hash))) {
      await recordLoginFailure(req, rateKey);
      return json({ error: "That username and password did not match another account." }, 401);
    }
    await clearLoginFailures(req, rateKey);
    const other = rows[0].id;
    const before = await q`SELECT count(*)::int AS n FROM bakes_done WHERE baker_id = ${me.id}`;
    await q.transaction([
      q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
        SELECT ${me.id}, ingredient, expires_on, quantity FROM pantry_items
        WHERE baker_id = ${other} ON CONFLICT (baker_id, ingredient) DO NOTHING`,
      q`INSERT INTO favorites SELECT ${me.id}, recipe_id FROM favorites
        WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`INSERT INTO bakes_done SELECT ${me.id}, recipe_id, done_at FROM bakes_done
        WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        SELECT ${me.id}, recipe_id, stars, review, photo FROM ratings
        WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`INSERT INTO imported_recipes SELECT ${me.id}, recipe_id, recipe
        FROM imported_recipes WHERE baker_id = ${other} ON CONFLICT DO NOTHING`,
      q`INSERT INTO bake_photos (baker_id, recipe_id, url)
        SELECT ${me.id}, recipe_id, url FROM bake_photos src
        WHERE src.baker_id = ${other} AND NOT EXISTS (
          SELECT 1 FROM bake_photos dst WHERE dst.baker_id = ${me.id}
            AND dst.recipe_id = src.recipe_id AND dst.url = src.url)`,
    ]);
    const after = await q`SELECT count(*)::int AS n FROM bakes_done WHERE baker_id = ${me.id}`;
    return json({ ok: true, mergedFrom: rows[0].name,
      bakesBefore: before[0].n, bakesAfter: after[0].n });
  }

  return json({ error: "Unknown action." }, 400);
}
