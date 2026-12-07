/**
 * Sourcing → Dropship images: the pure decision of what to add to a product. Client-safe, no I/O.
 * Rules (brief, 5 Dec):
 *  - append after the existing images, never replace or reorder; a copied image becomes primary only when there were none;
 *  - max 10 images: add what fits and say how many were left out;
 *  - skip a Sourcing photo already on the product (same content hash) → "already present";
 *  - a copied image staff deleted is never resurrected by an automatic run (on_link, bulk); the on-demand button may
 *    re-add it, and says it was removed before.
 */
export const MAX_IMAGES = 10;

export type EntryPoint = 'on_link' | 'on_demand' | 'bulk';
export type Candidate = { hash: string; sourcePath: string; bytes: number; url?: string | null };
export type ExistingCopy = { hash: string; url: string; removed: boolean };

export type AddPlan = {
  add: Candidate[];            // in Sourcing order
  alreadyPresent: Candidate[];
  previouslyRemovedSkipped: Candidate[];
  previouslyRemovedReadded: Candidate[];
  overCap: Candidate[];
  bytes: number;
  becomesPrimary: boolean;
};

export function planImageAdd(currentImages: readonly string[], candidates: readonly Candidate[], copies: readonly ExistingCopy[], entry: EntryPoint): AddPlan {
  const byHash = new Map(copies.map((c) => [c.hash, c]));
  const seen = new Set<string>();
  const plan: AddPlan = { add: [], alreadyPresent: [], previouslyRemovedSkipped: [], previouslyRemovedReadded: [], overCap: [], bytes: 0, becomesPrimary: false };
  let room = Math.max(0, MAX_IMAGES - currentImages.length);
  for (const c of candidates) {
    if (seen.has(c.hash)) continue;  // the same photo listed twice in Sourcing
    seen.add(c.hash);
    const prior = byHash.get(c.hash);
    if (prior && !prior.removed && currentImages.includes(prior.url)) { plan.alreadyPresent.push(c); continue; }
    if (c.url && currentImages.includes(c.url)) { plan.alreadyPresent.push(c); continue; }
    if (prior?.removed) {
      if (entry !== 'on_demand') { plan.previouslyRemovedSkipped.push(c); continue; }
      if (room <= 0) { plan.overCap.push(c); continue; }
      plan.previouslyRemovedReadded.push(c);
    } else if (room <= 0) {
      plan.overCap.push(c);
      continue;
    }
    plan.add.push(c);
    plan.bytes += c.bytes;
    room--;
  }
  plan.becomesPrimary = currentImages.length === 0 && plan.add.length > 0;
  return plan;
}

/** The sentence staff see after a run, e.g. "Added 3 of 5 — product is at the 10 image limit. 1 already present." */
export function planSummary(p: AddPlan, total: number): string {
  const parts: string[] = [];
  if (p.add.length) parts.push(p.overCap.length ? `Added ${p.add.length} of ${p.add.length + p.overCap.length} — product is at the ${MAX_IMAGES} image limit.` : `Added ${p.add.length} image${p.add.length === 1 ? '' : 's'} from Sourcing.`);
  else if (p.overCap.length) parts.push(`Added 0 of ${p.overCap.length} — product is at the ${MAX_IMAGES} image limit.`);
  if (p.alreadyPresent.length) parts.push(`${p.alreadyPresent.length} already present.`);
  if (p.previouslyRemovedReadded.length) parts.push(`${p.previouslyRemovedReadded.length} had been removed by staff before and ${p.previouslyRemovedReadded.length === 1 ? 'was' : 'were'} added back because you asked.`);
  if (p.previouslyRemovedSkipped.length) parts.push(`${p.previouslyRemovedSkipped.length} skipped: removed by staff before.`);
  if (!parts.length) parts.push(total ? 'Nothing to add.' : 'The Sourcing item has no photos.');
  if (p.add.length) parts.push('Each copied image must be reviewed for supplier branding before publishing.');
  return parts.join(' ');
}
