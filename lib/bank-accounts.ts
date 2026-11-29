/** Principal company bank accounts (migration 174 + 206 + 272): types + the lines shown to buyers. Pure, server/client safe. */
export type BankAccount = {
  id: string;
  currency: string;
  bank_name: string;
  account_holder: string;
  account_number: string;
  swift: string | null;
  routing_code: string | null;
  bank_address: string | null;
  intermediary: string | null;
  notes: string | null;
  active: boolean;
  legal_entity_id?: string | null;
  updated_at?: string;
};

export const BANK_COLS =
  'id, currency, bank_name, account_holder, account_number, swift, routing_code, bank_address, intermediary, notes, active, legal_entity_id, updated_at';

/** Label / value rows in the order buyers copy them into their banking app. */
export function bankLines(a: BankAccount): [string, string][] {
  const rawRouting = a.routing_code?.trim() || null;
  const isIban = rawRouting ? /^IBAN\s+/i.test(rawRouting) : false;
  const routingLabel = isIban ? 'IBAN' : 'Routing / sort code';
  const routingVal = isIban ? rawRouting!.replace(/^IBAN\s+/i, '') : rawRouting;
  return (
    [
      ['Account name', a.account_holder],
      ['Bank', a.bank_name],
      [isIban ? 'Account number' : 'Account number / IBAN', a.account_number],
      [routingLabel, routingVal],
      ['SWIFT / BIC', a.swift],
      ['Bank address', a.bank_address],
      ['Intermediary bank', a.intermediary],
      ['Currency', a.currency],
    ] as [string, string | null][]
  ).filter((r): r is [string, string] => !!r[1]);
}

/** Pick the active account for a currency (preferring a matching legalEntityId if that entity has an active account). */
export function accountFor(
  list: BankAccount[],
  currency: string | null | undefined,
  legalEntityId?: string | null,
): BankAccount | null {
  const c = (currency ?? '').toUpperCase();
  if (legalEntityId) {
    const byEntity = list.find((a) => a.active && a.currency === c && a.legal_entity_id === legalEntityId);
    if (byEntity) return byEntity;
  }
  return list.find((a) => a.active && a.currency === c) ?? null;
}
