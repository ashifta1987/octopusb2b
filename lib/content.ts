import 'server-only';
import { cacheLife, cacheTag } from 'next/cache';
import { createPublicClient } from '@/lib/supabase/server';

/** Site settings, content blocks and company profile — every text on the site comes from here (SPEC §8.4). */
export async function getSiteContent() {
    'use cache';
    cacheLife({ revalidate: 300 });
    cacheTag('site-content');
    const sb = createPublicClient();
    const [settings, blocks, company, branches, categories] = await Promise.all([
      sb.from('site_settings').select('key, value'),
      sb.from('content_blocks').select('key, value'),
      sb.from('company_profile').select('*').eq('id', 1).maybeSingle(),
      sb.from('branches').select('*').eq('active', true).order('sort'),
      sb.from('categories').select('id, name, slug, level, parent_id, hs_code, sort').eq('active', true).order('sort'),
    ]);
    const s: Record<string, unknown> = {};
    (settings.data ?? []).forEach((r) => (s[r.key] = r.value));
    const b: Record<string, string> = {};
    (blocks.data ?? []).forEach((r) => (b[r.key] = r.value));
    return {
      settings: s,
      blocks: b,
      company: company.data as Company | null,
      branches: (branches.data ?? []) as Branch[],
      categories: (categories.data ?? []) as Category[],
    };
}

export type Company = {
  legal_name: string;
  brand: string | null;
  tagline: string | null;
  address: string | null;
  address_cn: string | null;
  contact_person: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  website: string | null;
  legal_name_cn?: string | null;
  legal_name_ar?: string | null;
  registration_no?: string | null;
  tax_id?: string | null;
  registered_in?: string | null;
  governing_law?: string | null;
  /** Contact page · invoicing and billing entity (migration 341): company_profile.billing_entity_id → legal_entities. */
  billing_entity_id?: string | null;
};
export type BillingEntity = {
  legal_name: string; registered_in: string | null; registration_no: string | null; address: string | null; address_cn: string | null;
  status: string; active_from: string | null;
};

/** "Invoicing and billing entity", plus " — from <date>" while the legal entity is still upcoming (switches by itself on activation). */
export function billingEntityLabel(e: Pick<BillingEntity, 'status' | 'active_from'>): string {
  const base = 'Invoicing and billing entity';
  if (e.status !== 'upcoming' || !e.active_from) return base;
  const d = new Date(e.active_from);
  if (Number.isNaN(d.getTime())) return base;
  return `${base} — from ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`;
}

/** The legal entity the contact page shows as the invoicing and billing entity (null when none is set or it is missing). */
export async function getBillingEntity(id: string | null | undefined): Promise<BillingEntity | null> {
  'use cache';
  cacheLife({ revalidate: 300 });
  cacheTag('site-content');
  if (!id) return null;
  const { data } = await createPublicClient().from('legal_entities')
    .select('legal_name, registered_in, registration_no, address, address_cn, status, active_from').eq('id', id).maybeSingle();
  return (data as BillingEntity | null) ?? null;
}
export type Branch = {
  id: string; name: string; city: string | null; country: string | null; address: string | null; phone: string | null; email: string | null;
  // About page office card (migration 142)
  city_local?: string | null; province?: string | null; badge?: string | null; is_hq?: boolean; tagline?: string | null;
  specialities?: string[] | null; description?: string | null; hours?: string | null; tone?: string | null;
  // Contact page office card (migration 341)
  address_cn?: string | null; contact_person?: string | null; landline?: string | null;
};
export type Category = { id: string; name: string; slug: string; level: number; parent_id: string | null; hs_code: string | null; sort: number };

export function block(blocks: Record<string, string>, key: string, fallback = '') {
  return blocks[key] ?? fallback;
}

export function categoryPath(categories: Category[], id: string | null): Category[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const path: Category[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur) { path.unshift(cur); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
  return path;
}

export function descendantIds(categories: Category[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) categories.filter((c) => c.parent_id === out[i]).forEach((c) => out.push(c.id));
  return out;
}
