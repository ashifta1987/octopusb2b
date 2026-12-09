/**
 * Canonical issuing-company constants and pure helpers. Server- and client-safe (no DB/env dependencies).
 *
 * Octopus charges no VAT (9 Dec 2026): billing is issued by the Hong Kong entity, Sanford China Co., Limited,
 * which has no VAT or GST. isUaeVatEntity() and computeUaeVat() are kept — many call sites expect their shapes —
 * but they now always answer "no VAT", mirroring SQL is_uae_vat_entity() after migration 345. The seller's tax
 * registration number is no longer held here: it lived in this file in plain text, in a public repository, and
 * the only legitimate source for it is legal_entities.tax_id, read from the database when it is actually needed.
 */

export const UAE_ENTITY = {
  id: '00000000-0000-0000-0000-000000000002',
  code: 'AE-SANFORD',
  legal_name: 'Sanford Middle East DWC LLC',
  legal_name_ar: 'سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م',
  trading_as: 'Octopus B2B',
  licence: 'Licence 1156, Dubai Aviation City Corporation',
  address: 'Plot DLC-CL-2-WF, Plot: WF 1 & 2, Dubai Logistics District, Dubai Aviation City, 90196, Dubai, UAE',
  registered_in: 'Dubai, UAE',
  phone: '+971 52 195 2552',
  email: 'support@hostoctopus.com',
  website: 'octopusb2b.com',
} as const;

export const LEGACY_SZ_ENTITY_ID = '00000000-0000-0000-0000-000000000001';

export type EntityLike = {
  code?: string | null;
  legal_name?: string | null;
  legal_name_ar?: string | null;
  legal_name_cn?: string | null;
  registration_no?: string | null;
  tax_id?: string | null;
  registered_in?: string | null;
  address?: string | null;
  phone?: string | null;
  brand?: string | null;
};

/**
 * Whether the seller charges VAT. Always false: Octopus charges no VAT, and the Hong Kong entity that issues
 * billing has none to charge. Kept so the call sites that branch on it (document titles, the Tax ID label)
 * keep compiling and simply take the no-VAT branch. Mirrors SQL is_uae_vat_entity() after migration 345.
 */
// The entity argument is kept so the existing call sites compile unchanged; the answer no longer depends on it.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function isUaeVatEntity(ent?: EntityLike | null): boolean {
  return false;
}

/**
 * Mirror of SQL compute_uae_vat(). No VAT is ever charged, so this returns the subtotal untouched with a null
 * label — the same answer the database now gives for every entity and every buyer country.
 */
export function computeUaeVat(opts: {
  entity?: EntityLike | null;
  buyerCountry?: string | null;
  subtotalCents: number;
}): {
  applies: boolean;
  vatRateBp: number;
  vatCents: number;
  totalCents: number;
  vatLabel: string | null;
} {
  const sub = Number.isFinite(opts.subtotalCents) ? Math.round(opts.subtotalCents) : 0;
  return { applies: false, vatRateBp: 0, vatCents: 0, totalCents: sub, vatLabel: null };
}

/** Standard website/email legal footer line: "© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B". */
export function formatLegalCopyright(opts: {
  legalName?: string | null;
  tradingAs?: string | null;
  year?: number | null;
} = {}): string {
  const legal = (opts.legalName ?? '').trim() || UAE_ENTITY.legal_name;
  const trading = opts.tradingAs === null ? null : (opts.tradingAs ?? UAE_ENTITY.trading_as).trim();
  const y = opts.year ?? 2026;
  return `© ${y} ${legal}${trading ? `, trading as ${trading}` : ''}`;
}

/** Compact legal identity block for transactional emails and legal holding pages. */
export function formatCompanyEmailFooter(co?: EntityLike | null): string {
  const legal = (co?.legal_name ?? '').trim() || UAE_ENTITY.legal_name;
  const brand = (co?.brand ?? '').trim() || UAE_ENTITY.trading_as;
  const lic = (co?.registration_no ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.licence : '');
  const addr = (co?.address ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.address : '');
  const phone = (co?.phone ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.phone : '');
  return [
    `${legal} (trading as ${brand})`,
    lic,
    addr,
    phone,
  ]
    .filter(Boolean)
    .join(' · ');
}
