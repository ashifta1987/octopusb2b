/**
 * Dropship ← Sourcing link: the product category is resolved by the Sourcing record's category_id against the
 * categories table — never by matching names and never from a default. No match (or no category on the Sourcing
 * record) means blank: a wrong category is worse than none, because nobody checks a field that looks filled in.
 * Client-safe (no server imports).
 */
export type CategoryRow = { id: string; name: string };

export function categoryNameById(categoryId: string | null | undefined, categories: readonly CategoryRow[]): string | null {
  if (!categoryId) return null;
  const hit = categories.find((c) => c.id === categoryId);
  const name = hit?.name?.trim();
  return name ? name : null;
}

/** The starting category of a NEW dropship product: always blank (it is filled only from a Sourcing link). */
export const NEW_PRODUCT_CATEGORY = '';
