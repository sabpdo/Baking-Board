export interface IngredientDetail { amount: string | null; name: string }
export interface Recipe {
  id: number; title: string; creator: string; category: string;
  summary: string; tags: string[]; ingredients: string[];
  ingredientsDetail: IngredientDetail[]; method: string[];
  notes: string | null; yieldText: string | null; timeText: string | null;
  sourceUrl: string | null; embedUrl: string | null; featured: boolean;
  groupLabel: string | null; variantNote: string | null;
  extractionSource: string | null; sortOrder: number;
  imageUrl?: string | null; imported?: boolean;
}
export interface Idea { id: number; title: string; creator: string; summary: string; tags: string[]; sourceUrl: string | null; embedUrl: string | null; whyFits: string; imageUrl?: string | null; imageCredit?: string | null }
export interface BoardData { recipes: Recipe[]; ideas: Idea[]; pantry: string[]; exportedAt?: string }
export interface Rating { stars: number; review: string }
export interface Profile {
  id: string; name: string; emoji: string;
  pantry: string[]; favs: number[];
  done: Record<number, string>; ratings: Record<number, Rating>;
  photos: Record<number, string[]>; imported?: Recipe[];
}
export interface ProfileDB { activeId: string; profiles: Profile[] }
