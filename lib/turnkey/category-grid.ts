import 'server-only';
import { readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Turnkey category grid on /turnkey (owner, round 4). One config list drives the tiles — NOT the raw category values —
 * so the grid stays the same while the duplicate category names in turnkey_projects are consolidated.
 * `category` must equal a turnkey_projects.category value exactly: it is the catalogue filter the tile opens
 * (/turnkey/catalogue?category=…) and the value its project count is taken from.
 * Images: 560 × 374 WebP in public/images/marketing. A tile whose file is not there yet shows a same-size placeholder.
 */
export type TkCategoryTile = { category: string; file: string };

export const TK_CATEGORY_TILES: TkCategoryTile[] = [
  { category: 'Fitness & wellness', file: 'category-gym.webp' },
  { category: 'Cleaning & services', file: 'category-laundromat.webp' },
  { category: 'Food & beverage', file: 'category-bakery.webp' },
  { category: 'Retail & shop fit-outs', file: 'category-retail.webp' },
  { category: 'Healthcare', file: 'category-healthcare.webp' },
  { category: 'Education & childcare', file: 'category-education.webp' },
  { category: 'Vehicle & mobility', file: 'category-mobility.webp' },
  { category: 'Hospitality', file: 'category-hospitality.webp' },
  { category: 'Construction & building', file: 'category-construction.webp' },
  { category: 'Energy & environment', file: 'category-energy.webp' },
  { category: 'Agriculture & logistics', file: 'category-agriculture.webp' },
  { category: 'Electronics & technology', file: 'category-electronics.webp' },
  { category: 'Light industry', file: 'category-light-industry.webp' },
];

const DIR = path.join(process.cwd(), 'public', 'images', 'marketing');
const present: Set<string> = (() => {
  try {
    return new Set(readdirSync(DIR));
  } catch {
    return new Set();
  }
})();

/** Public URL of the tile image, or null while the file has not been supplied (read once at build / server start). */
export const tileImageSrc = (t: TkCategoryTile) => (present.has(t.file) ? `/images/marketing/${t.file}` : null);
