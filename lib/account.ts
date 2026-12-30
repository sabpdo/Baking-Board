/**
 * Pure account helpers shared by the client and the auth API.
 * No node imports here: app/page.tsx imports this in the browser.
 */

/** Trim + lowercase an email; null when it is not a plausible address. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  // One @, no spaces, a dot in the domain. Deliverability is proven by
  // the reset email actually arriving, not by a stricter pattern here.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

/** True when a login identifier should be looked up as an email. */
export const isEmailLike = (value: string) => value.trim().includes("@");

/**
 * The logged-out greeting. The full typed username, never just its
 * first letter: the old header showed a hard-coded "B" avatar circle
 * next to "Welcome back", which read as "Welcome back B".
 */
export function welcomeGreeting(username: string): string {
  const name = username.trim();
  return name ? `Welcome back, ${name}` : "Welcome back";
}
