export interface IngredientDetail {
  amount: string | null; name: string;
  /** Recipe component this belongs to ("cake", "frosting", "Earl Grey
   *  milk"), when the source groups ingredients by component. */
  component?: string | null;
}
export interface Recipe {
  id: number; title: string; creator: string; category: string;
  summary: string; tags: string[]; ingredients: string[];
  ingredientsDetail: IngredientDetail[]; method: string[];
  notes: string | null; yieldText: string | null; timeText: string | null;
  sourceUrl: string | null; embedUrl: string | null; featured: boolean;
  groupLabel: string | null; variantNote: string | null;
  extractionSource: string | null; sortOrder: number;
  imageUrl?: string | null; imported?: boolean;
  /** Extractor-queue imports only: the queue row id and the baker who
   *  submitted it. Set by /api/extractor, never stored in a profile;
   *  ownerId is what makes the recipe deletable by its importer. */
  extractorId?: string; ownerId?: string;
  /** Optional special tools & pans, only when the source names them. */
  tools?: string[];
}
export interface Idea { id: number; title: string; creator: string; summary: string; tags: string[]; sourceUrl: string | null; embedUrl: string | null; imageUrl?: string | null; imageCredit?: string | null }
export interface BoardData { recipes: Recipe[]; ideas: Idea[]; pantry: string[]; exportedAt?: string }
/** A review and its bake photo are one unit: `photo` is the attached
 *  bake photo URL (also present in Profile.photos). Undefined = legacy
 *  review (first bake photo is treated as attached); "" = explicitly
 *  no photo. */
/** stars is null for a review-only entry (written review, no star
 *  rating); older clients only ever send 1-5. */
export interface Rating { stars: number | null; review: string; photo?: string }
/** Per-ingredient pantry detail for use-it-up suggestions. */
export interface PantryMeta { expires?: string; quantity?: string }
export interface ReelCollection { id: string; name: string; urls: string[] }
export interface Profile {
  id: string; name: string; emoji: string;
  pantry: string[]; favs: number[];
  done: Record<number, string>; ratings: Record<number, Rating>;
  photos: Record<number, string[]>; imported?: Recipe[];
  /** Ids of own uploaded recipes the baker deleted. Kept so a stale
   *  on-device copy can never resurrect a deleted upload on merge. */
  deletedImportedIds?: number[];
  /** Keyed by cleaned ingredient name; expiry date (yyyy-mm-dd) + amount on hand. */
  pantryMeta?: Record<string, PantryMeta>;
  /** Special tools/pans this baker owns; recipes check needs against
   *  it. Private, like the pantry — only ever returned to the owner. */
  tools?: string[];
  /** Checked (= have) ingredient names per recipe id; unchecked = grocery list. */
  checkedIngredients?: Record<number, string[]>;
  /** Named collections of saved reel URLs (Watch). */
  reelCollections?: ReelCollection[];
  /** Reel URLs skipped in Watch (hidden until un-skipped). */
  skippedReels?: string[];
  /** Public cookbook ids this baker follows / likes (Discover). */
  followingCookbooks?: string[];
  likedCookbooks?: string[];
  /** Public profile photo (small data URL or https URL); null = monogram. */
  avatarUrl?: string | null;
  /** Short public caption under the baker's name (profile + Discover). */
  caption?: string;
  /** Own profile only: true once it has a password. Public profiles
   *  always report claimed:true so unclaimed accounts cannot be
   *  enumerated as claim targets. */
  claimed?: boolean;
  /** Server sync version (own profile only); stale saves conflict. */
  syncVersion?: number;
}
export interface ProfileDB { activeId: string; profiles: Profile[] }
