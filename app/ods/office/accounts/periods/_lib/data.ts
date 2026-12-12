import 'server-only';
import { createClient } from '@/lib/supabase/server';

export type PeriodRow = {
  id: string;
  entityId: string;
  entityName: string;
  label: string;
  startsOn: string;
  endsOn: string;
  status: 'open' | 'closed';
  closedAt: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
};
export type EntityOption = { value: string; label: string };

export type PeriodsResult =
  | { kind: 'ok'; rows: PeriodRow[]; entities: EntityOption[] }
  | { kind: 'not-installed' }
  | { kind: 'error'; error: string };

/** Migration 398 may not be applied yet: the table simply is not there, which is a state, not a failure. */
const NOT_INSTALLED = /does not exist|could not find the table|schema cache/i;

export async function loadPeriods(): Promise<PeriodsResult> {
  const sb = await createClient();
  const [{ data: entities }, periods] = await Promise.all([
    sb.from('legal_entities').select('id, code, legal_name').order('code'),
    sb.from('accounting_periods').select('id, legal_entity_id, label, starts_on, ends_on, status, closed_at, reopened_at, reopen_reason').order('starts_on', { ascending: false }).limit(200),
  ]);

  if (periods.error) {
    if (NOT_INSTALLED.test(periods.error.message ?? '')) return { kind: 'not-installed' };
    return { kind: 'error', error: 'We couldn’t load the accounting periods.' };
  }

  const name = new Map((entities ?? []).map((e) => [e.id as string, `${e.code ?? '—'} · ${e.legal_name ?? '—'}`]));
  return {
    kind: 'ok',
    entities: (entities ?? []).map((e) => ({ value: e.id as string, label: `${e.code ?? '—'} · ${e.legal_name ?? '—'}` })),
    rows: (periods.data ?? []).map((p) => ({
      id: p.id as string,
      entityId: p.legal_entity_id as string,
      entityName: name.get(p.legal_entity_id as string) ?? '—',
      label: (p.label as string) ?? '—',
      startsOn: p.starts_on as string,
      endsOn: p.ends_on as string,
      status: (p.status as 'open' | 'closed') ?? 'open',
      closedAt: (p.closed_at as string | null) ?? null,
      reopenedAt: (p.reopened_at as string | null) ?? null,
      reopenReason: (p.reopen_reason as string | null) ?? null,
    })),
  };
}
