/**
 * Canonical issuing company & UAE VAT constants and pure helpers.
 * Server- and client-safe (no DB/env dependencies).
 */

export const UAE_ENTITY = {
  id: '00000000-0000-0000-0000-000000000002',
  code: 'AE-SANFORD',
  legal_name: 'Sanford Middle East DWC LLC',
  legal_name_ar: 'سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م',
  trading_as: 'Octopus B2B',
  licence: 'Licence 1156, Dubai Aviation City Corporation',
  trn: '100074493600003',
  address: 'Plot DLC-CL-2-WF, Plot: WF 1 & 2, Dubai Logistics District, Dubai Aviation City, 90196, Dubai, UAE',
  registered_in: 'Dubai, UAE',
  phone: '+971 52 195 2552',
  email: 'support@hostoctopus.com',
  website: 'octopusb2b.com',
  charges_vat: false,
} as const;

export const LEGACY_SZ_ENTITY_ID = '00000000-0000-0000-0000-000000000001';

export const UAE_VAT_RATE_BP = 500; // 5.00%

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
  charges_vat?: boolean | null;
};

/** True when the entity row represents a VAT-charging UAE seller (registered in Dubai/UAE, TRN present, and charges_vat = true). */
export function isUaeVatEntity(ent: EntityLike | null | undefined): boolean {
  if (!ent || ent.charges_vat !== true) return false;
  const reg = (ent.registered_in ?? '').trim().toUpperCase();
  const hasUaeJurisdiction =
    reg === 'AE' ||
    reg === 'UAE' ||
    reg === 'UNITED ARAB EMIRATES' ||
    /\bDUBAI\b/i.test(ent.registered_in ?? '') ||
    (ent.code ?? '').trim().toUpperCase().startsWith('AE-');
  const hasTrn = Boolean((ent.tax_id ?? '').trim());
  return hasUaeJurisdiction && hasTrn;
}

/** Pure TypeScript mirror of SQL compute_uae_vat(): 5% only when seller is UAE VAT-registered AND buyer company is in 'AE'. */
export function computeUaeVat(opts: {
  entity: EntityLike | null | undefined;
  buyerCountry: string | null | undefined;
  subtotalCents: number;
}): {
  applies: boolean;
  vatRateBp: number;
  vatCents: number;
  totalCents: number;
  vatLabel: string | null;
} {
  const sub = Number.isFinite(opts.subtotalCents) ? Math.round(opts.subtotalCents) : 0;
  const uae = isUaeVatEntity(opts.entity);
  if (!uae || sub <= 0) {
    return { applies: uae, vatRateBp: 0, vatCents: 0, totalCents: sub, vatLabel: null };
  }
  const country = (opts.buyerCountry ?? '').trim().toUpperCase();
  if (country === 'AE') {
    const vatCents = Math.round((sub * UAE_VAT_RATE_BP) / 10000);
    return {
      applies: true,
      vatRateBp: UAE_VAT_RATE_BP,
      vatCents,
      totalCents: sub + vatCents,
      vatLabel: 'UAE VAT (5%)',
    };
  }
  return {
    applies: true,
    vatRateBp: 0,
    vatCents: 0,
    totalCents: sub,
    vatLabel: 'Zero-rated export',
  };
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
  const trn = (co?.tax_id ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.trn : '');
  const lic = (co?.registration_no ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.licence : '');
  const addr = (co?.address ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.address : '');
  const phone = (co?.phone ?? '').trim() || (legal === UAE_ENTITY.legal_name ? UAE_ENTITY.phone : '');
  return [
    `${legal} (trading as ${brand})`,
    lic,
    trn ? `TRN ${trn}` : '',
    addr,
    phone,
  ]
    .filter(Boolean)
    .join(' · ');
}
