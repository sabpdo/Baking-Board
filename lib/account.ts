/**
 * Pure account helpers shared by the client and the auth API.
 * No node imports here: app/page.tsx imports this in the browser.
 */
import type { Profile } from "./types.ts";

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

/** Same baker under two names ("Sabrina" vs "sabrinado"): one
 *  normalized name is a prefix of the other. */
const nameKey = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, "");
export const sameBakerName = (a: string, b: string) => {
  const x = nameKey(a), y = nameKey(b);
  return x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x));
};

/**
 * Does this on-device copy of a profile hold anything the server
 * copy does not? The state API returns only public fields for other
 * bakers (favorites, ratings, photos, uploads; never done dates or
 * pantry), and every tab writes that sanitized copy back to
 * localStorage. So a fresh tab's local "Sabrina" is usually just an
 * echo of the server's public fields — treating that echo as a
 * split-identity rescue merged nothing, dropped the real Sabrina
 * account from the UI, and hid the merge-accounts offer, leaving
 * "sabrinado" showing 1 upload / 0 made with no explanation.
 * Only a local copy with private or extra data (done dates, pantry,
 * uploads/favorites/ratings/photos the server copy lacks) is a
 * genuine on-device history worth rescuing into the logged-in
 * account. With no server copy, any data at all counts.
 */
export function localCopyAddsData(local: Profile, server?: Profile): boolean {
  const extra = <T,>(mine: T[], theirs: T[] | undefined) => {
    const known = new Set(theirs ?? []);
    return mine.some((x) => !known.has(x));
  };
  if (Object.keys(local.done ?? {}).length > 0) return true;
  if ((local.pantry ?? []).length > 0) return true;
  if ((local.tools ?? []).length > 0) return true;
  if (Object.keys(local.checkedIngredients ?? {}).length > 0) return true;
  if ((local.reelCollections ?? []).length > 0) return true;
  if ((local.skippedReels ?? []).length > 0) return true;
  if ((local.likedCookbooks ?? []).length > 0) return true;
  if (extra(local.favs ?? [], server?.favs)) return true;
  if (extra((local.imported ?? []).map((r) => r.id),
    (server?.imported ?? []).map((r) => r.id))) return true;
  if (extra(Object.keys(local.ratings ?? {}),
    Object.keys(server?.ratings ?? {}))) return true;
  const serverPhotos = new Set(Object.values(server?.photos ?? {}).flat());
  if (Object.values(local.photos ?? {}).flat()
    .some((u) => !serverPhotos.has(u))) return true;
  return false;
}

/**
 * The logged-out greeting. The full typed username, never just its
 * first letter: the old header showed a hard-coded "B" avatar circle
 * next to "Welcome back", which read as "Welcome back B".
 */
export function welcomeGreeting(username: string): string {
  const name = username.trim();
  return name ? `Welcome back, ${name}` : "Welcome back";
}

/** Should the merge-accounts prompt show for a same-name sibling?
 *  Only when the sibling actually holds meaningful history this
 *  account lacks. The p1 "Sabrina" profile holds a single rating
 *  (recipe 5, which sabrinado also has) and nothing else, yet every
 *  tab showed "merge Sabrina" — a false prompt that pointed at the
 *  wrong fix while the real issue was unsynced local history on
 *  the sabrinado account itself. One shared rating/favorite is an
 *  echo, not a split identity worth a password merge. */
export function siblingHoldsMeaningfulData(sibling: Profile, mine: Profile): boolean {
  const extra = <T,>(theirs: T[], ours: T[]) => {
    const known = new Set(ours);
    return theirs.filter((x) => !known.has(x)).length;
  };
  const extraImported = extra((sibling.imported ?? []).map((r) => r.id),
    (mine.imported ?? []).map((r) => r.id));
  const extraDone = extra(Object.keys(sibling.done ?? {}),
    Object.keys(mine.done ?? {}));
  const myPhotos = new Set(Object.values(mine.photos ?? {}).flat());
  const extraPhotos = Object.values(sibling.photos ?? {}).flat()
    .filter((u) => !myPhotos.has(u)).length;
  if (extraImported > 0 || extraDone > 0 || extraPhotos > 0) return true;
  const extraSmall = extra(sibling.favs ?? [], mine.favs ?? []) +
    extra(Object.keys(sibling.ratings ?? {}), Object.keys(mine.ratings ?? {}));
  return extraSmall > 1;
}
