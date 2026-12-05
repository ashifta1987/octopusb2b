// 307 · "Orders cannot be quoted" — shown to staff on the dropship catalogue and product editor (both trees) while no
// processing fee version is active. Publishing no longer waits for a fee version (it belongs to Warehousing), but every
// order quote refuses with NO_FEE_VERSION until one is active; this says so here instead of at a merchant's checkout.
import Link from 'next/link';
import { DsNotice } from '@/components/dropship-ui';
import { createClient } from '@/lib/supabase/server';

export async function QuoteReadinessNotice({ productStatus }: { productStatus?: string | null } = {}) {
  const sb = await createClient();
  const { data, error } = await sb.rpc('ds_quote_readiness');
  if (error || !data) return null;
  const r = data as { can_quote: boolean; active_products: number; pending_fee_versions: number };
  if (r.can_quote) return null;
  if (productStatus !== undefined && productStatus !== 'active') {
    // a draft in the editor: say it once, softly — it can still be published
    return (
      <DsNotice tone="info" title="Orders can't be quoted yet" testId="quote-readiness-notice">
        No processing fee version is active. You can publish this product, but merchants can&rsquo;t order it until one is
        activated in <Link href="/office/warehouse/fees" className="underline font-semibold">Warehouse › Fees and plans</Link>.
      </DsNotice>
    );
  }
  const n = Number(r.active_products);
  return (
    <DsNotice tone="warn" title="Orders cannot be quoted until a fee version is active" testId="quote-readiness-notice">
      {n > 0
        ? `${n} published product${n === 1 ? '' : 's'} can't be ordered: every order quote is refused (no active processing fee version). `
        : 'Every order quote is refused (no active processing fee version). '}
      Activate one in <Link href="/office/warehouse/fees" className="underline font-semibold">Warehouse › Fees and plans</Link>
      {Number(r.pending_fee_versions) > 0 ? ` — ${r.pending_fee_versions} proposal${Number(r.pending_fee_versions) === 1 ? ' is' : 's are'} waiting for approval.` : '.'}
    </DsNotice>
  );
}
