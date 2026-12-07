import { getSession } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import { isValidTableIdentifier } from '@/lib/pricing/versions';

/**
 * CSV export for Pricing v2 versioned tables via pricing_export_versions().
 * Enforces staff + 2FA + pricing_can('export') + require_step_up() + formula cell sanitisation in Postgres.
 */
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return new Response('Unauthorized', { status: 401 });
  if (!s.isStaff || s.aal !== 'aal2') return new Response('Forbidden', { status: 403 });

  const url = new URL(req.url);
  const table = (url.searchParams.get('table') ?? 'commercial_rule_versions').trim() || 'commercial_rule_versions';
  const scope = (url.searchParams.get('scope') ?? '').trim() || null;

  if (!isValidTableIdentifier(table)) {
    return new Response('Invalid governed table', { status: 400 });
  }

  const sb = await createClient();
  const { data: allowed } = await sb.rpc('pricing_can', { p_action: 'export' });
  if (!allowed) return new Response('Forbidden', { status: 403 });

  const { data, error } = await sb.rpc('pricing_export_versions', {
    p_table: table,
    p_format: 'csv',
    p_scope_key: scope,
  });

  if (error) {
    if (isStepUpError(error)) {
      return Response.redirect(new URL(stepUpRedirect(`/admin/pricing/versions?table=${encodeURIComponent(table)}`), url.origin), 307);
    }
    const status = /FORBIDDEN/i.test(error.message) ? 403 : 400;
    return new Response(error.message, { status });
  }

  const csv = typeof data === 'string' ? data : '';
  const safeTable = table.replace(/[^a-z0-9_]/gi, '_');
  const filename = `pricing-${safeTable}-${new Date().toISOString().slice(0, 10)}.csv`;

  return new Response(`\uFEFF${csv}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
