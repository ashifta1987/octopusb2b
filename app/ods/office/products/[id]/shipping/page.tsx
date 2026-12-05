// Catalogue › Product › Shipping and customs data (item master). Sourcing staff and above (products/edit). Merchants never.
import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { ItemShippingScreen, type ItemShippingData } from './_components/item-shipping-screen';

export const metadata = { title: 'Shipping and customs data · Product' };
type Params = Promise<{ id: string }>;

// cm numbers → the mm text staff are used to (exact: ×10 of a 2-decimal cm value)
const cm = (d: number[] | null) => (d ? `${d.map((x) => Math.round(Number(x) * 100) / 10).join('*')}mm` : '');

async function Content({ params }: { params: Params }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  await requireStaff('products', 'edit', `/office/products/${id}/shipping`);
  const sb = await createClient();
  // im_item_for_product: the product's own figures through a staff-only read (some products columns are hidden from users)
  const { data: src, error } = await sb.rpc('im_item_for_product', { p_product: id });
  if (error) throw new Error(`Could not load this product: ${error.message}`);
  type Src = { product_id: string; item_id: string; sku: string | null; title: string; moq: number | null;
    supplier_text: Record<string, string | null>;
    item: { weight_g: number | null; box: number[] | null; product: number[] | null; carton: number[] | null; qty_per_carton: number | null;
            carton_gross_g: number | null; origin_country: string | null; hs_code: string | null } };
  const p = src as Src | null;
  if (!p) notFound();
  const im = p.item;
  const [{ data: history }, { data: check }, { data: tariff }] = await Promise.all([
    sb.from('item_master_changes').select('id, field, old_value, new_value, raw_input, reason, affected_products, changed_by, changed_at')
      .eq('item_id', p.item_id).order('changed_at', { ascending: false }).limit(200),
    sb.rpc('im_shipping_check', { p_item: p.item_id, p_input: {} }),
    sb.from('item_master').select('hs_code, hs_verified, hs_verified_code, hs_verified_at, hs_verified_by').eq('id', p.item_id).maybeSingle(),
  ]);
  const checkedBy = tariff?.hs_verified_by ? (await sb.from('profiles').select('full_name').eq('id', tariff.hs_verified_by as string).maybeSingle()).data?.full_name ?? 'Staff' : null;
  const people = [...new Set((history ?? []).map((h) => h.changed_by).filter(Boolean))] as string[];
  const { data: profs } = people.length ? await sb.from('profiles').select('id, full_name').in('id', people) : { data: [] as { id: string; full_name: string | null }[] };
  const name = new Map((profs ?? []).map((x) => [x.id as string, (x.full_name as string | null) ?? 'Staff']));
  const c = (check ?? { errors: [], warnings: [], affected_products: [] }) as { errors: string[]; warnings: string[]; affected_products: ItemShippingData['affected'] };
  const data: ItemShippingData = {
    productId: p.product_id,
    itemId: p.item_id,
    sku: p.sku,
    title: p.title,
    current: {
      net_weight: im.weight_g != null ? `${im.weight_g}g` : '',
      product_size: cm(im.product),
      retail_box: cm(im.box),
      carton_size: cm(im.carton),
      qty_per_carton: im.qty_per_carton != null ? String(im.qty_per_carton) : '',
      gross_weight: im.carton_gross_g != null ? `${im.carton_gross_g}g` : '',
      origin_country: im.origin_country ?? '',
      hs_code: im.hs_code ?? '',
      moq: p.moq != null ? String(p.moq) : '',
    },
    supplierText: p.supplier_text,
    tariff: tariff?.hs_verified && tariff.hs_verified_code === tariff.hs_code
      ? { checked: true, by: (checkedBy as string | null) ?? null, at: (tariff.hs_verified_at as string | null) ?? null }
      : { checked: false, by: null, at: null },
    currentProblems: c.errors ?? [],
    currentWarnings: c.warnings ?? [],
    affected: c.affected_products ?? [],
    history: (history ?? []).map((h) => ({
      id: h.id as string, field: h.field as string, old: (h.old_value as string | null) ?? null, new: (h.new_value as string | null) ?? null,
      raw: (h.raw_input as string | null) ?? null, reason: h.reason as string, affected: Number(h.affected_products ?? 0),
      by: h.changed_by ? name.get(h.changed_by as string) ?? 'Staff' : 'Staff (account removed)', at: h.changed_at as string,
    })),
  };
  return <ItemShippingScreen data={data} />;
}

export default function Page({ params }: { params: Params }) {
  return (
    <div className="grid min-w-0 gap-4" data-testid="item-shipping-page">
      <nav aria-label="Breadcrumb" className="text-ods-small text-ods-slate">
        <Link href="/office/products" className="underline">Product moderation</Link> / Shipping and customs data
      </nav>
      <Suspense fallback={<Skeleton lines={8} label="Loading shipping and customs data…" />}>
        <Content params={params} />
      </Suspense>
    </div>
  );
}
