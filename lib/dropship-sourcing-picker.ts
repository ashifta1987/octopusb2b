export const SOURCING_PICKER_PAGE_SIZE = 25;
export const SOURCING_PICKER_MAX_Q_LENGTH = 200;

export type SourcingPickerRawParams = {
  q?: string | string[] | null;
  page?: string | string[] | null;
};

export type SourcingPickerQuery = {
  q: string;
  page: number;
  pageSize: number;
  offset: number;
};

export type SourcingPickerPagination = {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  offset: number;
  from: number;
  to: number;
};

function firstParam(raw: string | string[] | null | undefined): string {
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return raw == null ? '' : String(raw);
}

/** Normalise search query from URL searchParams: trim and cap length safely. */
export function normalizeSourcingSearchQuery(raw: string | string[] | null | undefined): string {
  const trimmed = firstParam(raw).trim();
  if (!trimmed) return '';
  return trimmed.slice(0, SOURCING_PICKER_MAX_Q_LENGTH);
}

/**
 * Escape SQL ILIKE special characters (`\`, `%`, `_`) so user input matches literally
 * when paired with `ESCAPE '\'`. Matches `list_sourcing_candidates_for_dropship_page`.
 */
export function escapeIlikePattern(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/** Build a `%...%` ILIKE pattern with wildcards escaped. Empty input yields `null`. */
export function buildIlikeContainsPattern(raw: string | string[] | null | undefined): string | null {
  const q = normalizeSourcingSearchQuery(raw);
  if (!q) return null;
  return `%${escapeIlikePattern(q)}%`;
}

/** Parse positive 1-based page number (invalid / <1 falls back to 1). */
export function parseSourcingPickerPage(raw: string | string[] | null | undefined): number {
  const s = firstParam(raw).trim();
  if (!/^\d+$/.test(s)) return 1;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/** Parse `{ q, page }` URL searchParams into `{ q, page, pageSize, offset }`. */
export function parseSourcingPickerParams(
  sp: SourcingPickerRawParams,
  pageSize = SOURCING_PICKER_PAGE_SIZE,
): SourcingPickerQuery {
  const safeSize = Math.max(1, Math.min(100, Math.floor(pageSize)));
  const q = normalizeSourcingSearchQuery(sp.q);
  const page = parseSourcingPickerPage(sp.page);
  return {
    q,
    page,
    pageSize: safeSize,
    offset: (page - 1) * safeSize,
  };
}

/** Clamp requested page against totalCount and compute `Showing x–y of N` bounds. */
export function clampSourcingPickerPage(
  requestedPage: number,
  totalCount: number,
  pageSize = SOURCING_PICKER_PAGE_SIZE,
): SourcingPickerPagination {
  const safeSize = Math.max(1, Math.min(100, Math.floor(pageSize)));
  const safeTotal = Math.max(0, Math.floor(totalCount));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const page = Math.max(1, Math.min(Math.floor(requestedPage) || 1, totalPages));
  const offset = (page - 1) * safeSize;
  const from = safeTotal === 0 ? 0 : offset + 1;
  const to = safeTotal === 0 ? 0 : Math.min(safeTotal, offset + safeSize);
  return {
    page,
    pageSize: safeSize,
    totalCount: safeTotal,
    totalPages,
    offset,
    from,
    to,
  };
}

/** Build a `/office/dropship/import` URL preserving `q` and omitting default `page=1`. */
export function buildSourcingPickerHref(
  basePath: string,
  params: { q?: string | null; page?: number | null; hash?: string | null },
): string {
  const p = new URLSearchParams();
  const q = normalizeSourcingSearchQuery(params.q);
  if (q) p.set('q', q);
  const page = params.page && params.page > 1 ? Math.floor(params.page) : 1;
  if (page > 1) p.set('page', String(page));
  const qs = p.toString();
  const hash = params.hash ? (params.hash.startsWith('#') ? params.hash : `#${params.hash}`) : '';
  return `${basePath}${qs ? `?${qs}` : ''}${hash}`;
}
