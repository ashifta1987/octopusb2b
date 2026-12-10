import 'server-only';
import type { createAdminClient } from '@/lib/supabase/server';
import type { InitialProductData } from './product-form';

export async function loadMerchantQuotes(
  initial: InitialProductData,
  admin: ReturnType<typeof createAdminClient>,
  canSeeCosts: boolean,
) {
  const variantId = initial.variants[0]?.id;
  if (variantId && canSeeCosts) {
    const quotes: NonNullable<InitialProductData['merchantQuotes']> = {};
    await Promise.all(initial.routes.filter(route => route.is_active).map(async route => {
      // Use only the variant and active lanes loaded through the staff-scoped queries.
      const { data, error } = await admin.rpc('ds_variant_landed', {
        p_variant_id: variantId,
        p_country: route.destination_country,
        p_method: route.shipping_method,
        p_mode: route.incoterm,
        p_extra_cents: 0,
      });
      if (error || !data?.ok) {
        console.warn('Dropship editor quote unavailable', error?.code ?? data?.code ?? 'NO_QUOTE');
        return;
      }
      const key = [route.destination_country, route.shipping_method, route.incoterm].join(':');
      quotes[key] = {
        product: Number(data.product_cents),
        fee: Number(data.processing_cents),
        shipping: Number(data.shipping_cents),
        total: Number(data.landed_usd_cents),
      };
    }));
    initial.merchantQuotes = quotes;
  }
}
