import { createHash, randomBytes } from "node:crypto";

/**
 * Password-reset email (Dec 29, 2026).
 * Provider: Resend's HTTP API, no SDK. Configured by environment only:
 *   RESEND_API_KEY  required to send anything
 *   EMAIL_FROM      sender, e.g. "Baking Hub <hello@yourdomain.com>"
 *                   (defaults to Resend's onboarding sender, which only
 *                   delivers to the Resend account owner's address —
 *                   set EMAIL_FROM on a verified domain for everyone)
 *   APP_URL         public origin for reset links, e.g.
 *                   https://baking-inspiration-board.vercel.app
 *                   (falls back to Vercel's production URL, then the
 *                   request origin)
 * Without RESEND_API_KEY nothing is sent and the API says so plainly;
 * it never claims a reset email went out.
 */
export const emailConfigured = () => Boolean(process.env.RESEND_API_KEY);

/** Reset tokens: 32 random bytes, only the SHA-256 hash is stored. */
export const newResetToken = () => randomBytes(32).toString("base64url");
export const resetTokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const RESET_TOKEN_MINUTES = 60;

export function appOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  return new URL(req.url).origin;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

async function sendEmail(args: {
  to: string; subject: string; text: string; html: string;
}): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const from = process.env.EMAIL_FROM?.trim() || "Baking Hub <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [args.to], subject: args.subject,
        text: args.text, html: args.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error("email rejected:", res.status);
    return res.ok;
  } catch (e) {
    console.error("email failed:", e instanceof Error ? e.message : "unknown");
    return false;
  }
}

/** Send the reset link. Returns false (never throws) when unconfigured
 *  or the provider rejects it, so the caller can stay generic. */
export async function sendPasswordResetEmail(args: {
  to: string; username: string; resetUrl: string;
}): Promise<boolean> {
  const text = [
    `Hi ${args.username},`,
    "",
    "Someone asked to reset the password for your Baking Hub account.",
    `Set a new password here (the link works once and expires in ${RESET_TOKEN_MINUTES} minutes):`,
    args.resetUrl,
    "",
    "If that was not you, ignore this email — your password stays as it is.",
  ].join("\n");
  const html = `<p>Hi ${escapeHtml(args.username)},</p>`
    + `<p>Someone asked to reset the password for your Baking Hub account.</p>`
    + `<p><a href="${escapeHtml(args.resetUrl)}">Set a new password</a> `
    + `(the link works once and expires in ${RESET_TOKEN_MINUTES} minutes).</p>`
    + `<p>If that was not you, ignore this email — your password stays as it is.</p>`;
  return sendEmail({ to: args.to, subject: "Reset your Baking Hub password", text, html });
}

export const VERIFY_TOKEN_MINUTES = 60 * 24;

/** Email ownership proof. Password reset only ever mails a verified
 *  address, so an unverified email on an account cannot be used to
 *  take it over. Without RESEND_API_KEY nothing is sent and the API
 *  labels verification unavailable instead of claiming success. */
export async function sendVerificationEmail(args: {
  to: string; username: string; verifyUrl: string;
}): Promise<boolean> {
  const text = [
    `Hi ${args.username},`,
    "",
    "Confirm this email for your Baking Hub account (used for password resets):",
    args.verifyUrl,
    "",
    `The link works once and expires in ${VERIFY_TOKEN_MINUTES / 60} hours. `
      + "If you did not add this email, ignore this message.",
  ].join("\n");
  const html = `<p>Hi ${escapeHtml(args.username)},</p>`
    + `<p>Confirm this email for your Baking Hub account (used for password resets):</p>`
    + `<p><a href="${escapeHtml(args.verifyUrl)}">Verify my email</a> `
    + `(the link works once and expires in ${VERIFY_TOKEN_MINUTES / 60} hours).</p>`
    + `<p>If you did not add this email, ignore this message.</p>`;
  return sendEmail({ to: args.to, subject: "Verify your Baking Hub email", text, html });
}
