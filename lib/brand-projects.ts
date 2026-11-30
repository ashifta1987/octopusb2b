import { COUNTRY_NAMES } from '@/lib/format';

/**
 * Make My Brand — labels and the staff status rules (bug 2, 8 Nov 2026). Pure, unit-tested. The database function
 * set_brand_project_status() enforces the same rules; this only decides which controls the Admin page shows.
 */
export const BRAND_METHOD: Record<string, string> = { pad: 'Pad or silk print', laser: 'Laser engraving', uv: 'UV print', box: 'Branded colour box', inserts: 'Inserts and manuals', unsure: 'Not sure yet' };
export const BRAND_PACK: Record<string, string> = { standard: 'Plain box with your label', colour_box: 'Branded colour box', gift_box: 'Premium gift box', unsure: 'Not sure yet' };
export type BrandArtworkRoute = 'send_ready' | 'design_for_me' | 'logo_only';
export const BRAND_ARTWORK_ROUTE_OPTIONS: readonly { value: BrandArtworkRoute; label: string }[] = [
  { value: 'send_ready', label: 'Send print-ready artwork' },
  { value: 'design_for_me', label: 'Design it for me' },
  { value: 'logo_only', label: 'Logo only' },
] as const;
export const BRAND_ARTWORK_ROUTE: Record<string, string> = {
  send_ready: 'Send print-ready artwork',
  design_for_me: 'Design it for me',
  logo_only: 'Logo only',
};
export const BRAND_SURFACES = [
  { id: 'Product print', method: 'pad' as const },
  { id: 'Retail box', method: 'box' as const },
  { id: 'Manual', method: 'inserts' as const },
  { id: 'Master carton marks', method: 'box' as const },
  { id: 'Barcode / EAN', method: 'inserts' as const },
] as const;

export type BrandFieldErrors = Partial<Record<'brandName' | 'artworkRoute' | 'neededBy', string>>;

/** Local calendar date YYYY-MM-DD in the caller's timezone. */
export function localTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Validates Make My Brand fields added in migration 273 (pure, unit-tested). */
export function validateBrandFields(
  input: { brandName: string; artworkRoute: string; neededBy?: string },
  todayIso: string = localTodayIso(),
): BrandFieldErrors {
  const errs: BrandFieldErrors = {};
  const name = input.brandName.trim();
  if (!name) {
    errs.brandName = 'Enter your brand or label name.';
  } else if (name.length > 120) {
    errs.brandName = 'Keep the brand name to 120 characters or fewer.';
  }
  if (!['send_ready', 'design_for_me', 'logo_only'].includes(input.artworkRoute)) {
    errs.artworkRoute = 'Choose how you want to send artwork.';
  }
  const nb = (input.neededBy ?? '').trim();
  if (nb) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nb)) {
      errs.neededBy = 'Enter a valid needed-by date.';
    } else {
      const [y, m, d] = nb.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
        errs.neededBy = 'Enter a valid needed-by date.';
      } else if (nb < todayIso) {
        errs.neededBy = 'You cannot submit a request for a date in the past.';
      }
    }
  }
  return errs;
}
export const BRAND_STEPS = ['submitted', 'proof', 'sample', 'quoted', 'production', 'stocked'] as const;
export const BRAND_STATUS_LABEL: Record<string, string> = {
  submitted: 'Submitted', proof: 'Proof', sample: 'Sample', quoted: 'Quoted', production: 'In production', stocked: 'Stocked', closed: 'Closed',
};

export type BrandRow = {
  id: string; ref: string; status: string; closed_from: string | null; created_at: string; status_changed_at: string | null;
  org_id: string; company: string; product_id: string | null; product_title: string | null; product_slug: string | null; product_link: string | null;
  quantity: number | null; markets: string[]; method: string | null; packaging: string | null; colours: string | null; logo_paths: string[];
  stock_destination: string | null; bulk_country: string | null; stores: string[]; note: string | null;
  manager_id: string | null; manager_name: string | null; paid: boolean;
};
export const BRAND_TONE: Record<string, 'blue' | 'amber' | 'green' | 'gray'> = { submitted: 'blue', proof: 'amber', sample: 'blue', quoted: 'amber', production: 'blue', stocked: 'green', closed: 'gray' };
export const brandDestination = (r: Pick<BrandRow, 'stock_destination' | 'bulk_country'>) =>
  r.stock_destination === 'bulk' ? `Bulk to ${COUNTRY_NAMES[r.bulk_country ?? ''] ?? r.bulk_country ?? '—'}` : r.stock_destination === 'warehouse' ? 'Octopus warehouse' : '—';


export type BrandMove = { to: string; label: string; needsReason: boolean; disabled?: string; reopen?: boolean };

/** Moves the Admin page offers for a project. */
export function brandMoves(p: { status: string; closed_from: string | null; paid: boolean }, isAdmin: boolean): BrandMove[] {
  if (p.status === 'closed') {
    const back = p.closed_from ?? 'submitted';
    return isAdmin ? [{ to: back, label: `Reopen → ${BRAND_STATUS_LABEL[back] ?? back}`, needsReason: false, reopen: true }] : [];
  }
  const moves: BrandMove[] = BRAND_STEPS.filter((s) => s !== p.status).map((s) => ({ to: s, label: BRAND_STATUS_LABEL[s], needsReason: false }));
  moves.push({ to: 'closed', label: 'Close', needsReason: true, disabled: p.paid && !isAdmin ? 'Payment received on this project: only an admin can close it.' : undefined });
  return moves;
}

/** Plain-language errors for the database rule codes. */
export function brandStatusError(message: string): string {
  const m = /^(FORBIDDEN|NOT_FOUND|INVALID_STATUS|NO_CHANGE|ADMIN_ONLY|REOPEN_TO_PREVIOUS|REASON_REQUIRED|ADMIN_ONLY_PAID): ?(.*)$/.exec(message);
  if (!m) return message;
  return m[2] ? m[2].charAt(0).toUpperCase() + m[2].slice(1) + '.' : 'Not allowed.';
}
