import Link from 'next/link';
import { can, getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { StaffCalculatorEmbed } from './staff-calculator-embed';

export interface StaffOrderProfitabilityEmbedProps {
  quoteType?: 'quote' | 'brand_quote' | 'tk_quote';
  quoteId?: string | null;
  orderId?: string | null;
  initialInputs?: Record<string, unknown>;
}

/**
 * Finance/Admin-only profitability embed for staff quote and order views.
 * Evaluates pricing_check_quote_loss_flag when a quote UUID (or order's linked quote_id) is available,
 * flags loss-making or unknown-cost records fail-closed, links to /admin/pricing/profitability,
 * and embeds Calculator K. Returns null for non-Finance/non-Admin staff.
 */
type QuoteLossFlagRow = {
  flagged: boolean;
  flag_kind: string;
  profit_status: string;
  cost_source_status: string;
  margin_bp: number | null;
  quote_code?: string;
};

export async function StaffOrderProfitabilityEmbed({
  quoteType = 'quote',
  quoteId,
  orderId,
  initialInputs,
}: StaffOrderProfitabilityEmbedProps) {
  const session = await getSession();
  if (!session || !session.isStaff || session.aal !== 'aal2') return null;
  if (!session.isAdmin && !can(session, 'finance', 'view')) return null;

  let resolvedQuoteId = quoteId && /^[0-9a-f-]{36}$/i.test(quoteId) ? quoteId : null;
  if (!resolvedQuoteId && orderId && /^[0-9a-f-]{36}$/i.test(orderId)) {
    const sb = await createClient();
    const { data: ord } = await sb.from('orders').select('quote_id').eq('id', orderId).maybeSingle();
    if (ord?.quote_id && /^[0-9a-f-]{36}$/i.test(String(ord.quote_id))) {
      resolvedQuoteId = String(ord.quote_id);
    }
  }

  let flag: QuoteLossFlagRow | null = null;

  if (resolvedQuoteId) {
    const sb = await createClient();
    const { data, error } = await sb.rpc('pricing_check_quote_loss_flag', {
      p_quote_type: quoteType,
      p_quote_id: resolvedQuoteId,
    });
    if (!error && data && typeof data === 'object') {
      flag = data as QuoteLossFlagRow;
    }
  }

  return (
    <div className="flex flex-col gap-3" data-testid="staff-profitability-embed-wrap">
      {flag && flag.flagged && (
        <div
          role="status"
          data-testid="staff-quote-loss-flag-banner"
          className={
            flag.flag_kind === 'loss_making'
              ? 'rounded-[12px] border border-bad/40 bg-bad-bg px-4 py-3 text-xs text-bad font-semibold flex flex-wrap items-center justify-between gap-2'
              : 'rounded-[12px] border border-warn-line bg-warn-bg px-4 py-3 text-xs text-ink font-semibold flex flex-wrap items-center justify-between gap-2'
          }
        >
          <span>
            {flag.flag_kind === 'loss_making'
              ? `LOSS-MAKING FLAG (${flag.quote_code ?? quoteType}): negative margin (${flag.margin_bp ?? 'unknown'} bp).`
              : flag.flag_kind === 'below_min_margin'
                ? `BELOW MIN MARGIN (${flag.quote_code ?? quoteType}): margin ${flag.margin_bp ?? 'unknown'} bp.`
                : `Unknown — cost not entered (${flag.cost_source_status}).`}
          </span>
          <Link href="/admin/pricing/profitability" className="underline text-coral-text">
            Open Profitability &amp; OpEx →
          </Link>
        </div>
      )}
      <div className="flex items-center justify-end">
        <Link
          href="/admin/pricing/profitability"
          data-testid="staff-profitability-dashboard-link"
          className="text-xs font-semibold text-coral-text underline"
        >
          Open Profitability &amp; OpEx dashboard →
        </Link>
      </div>
      <StaffCalculatorEmbed
        code="K"
        title="Internal profitability (Finance / Admin only)"
        initialInputs={initialInputs}
      />
    </div>
  );
}
