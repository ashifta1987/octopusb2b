// Stock flow · Receive stock: the stock owners a notice can name (wh_stock_notice_owners(), 298). Pure; tests in
// tests/unit/private-pools.test.ts.

/** A 3PL client (by organisation) or a merchant who owns private stock (by stock owner; no organisation id). */
export type NoticeOwner = {
  kind?: 'client' | 'merchant'; org_id: string | null; owner_id?: string | null; name: string; preferred_warehouse: string | null;
};

export const OCTOPUS_OWNER = 'octopus';

/** The select value of an owner, prefixed by kind, so a client's org id and a merchant's owner id never collide. */
export const ownerValue = (o: NoticeOwner) =>
  (o.kind === 'merchant' ? `merchant:${o.owner_id ?? ''}` : `client:${o.org_id ?? ''}`);

/** octopus → both null; client:<org> → orgId; merchant:<stock owner> → ownerId. */
export function parseOwnerValue(v: string): { orgId: string | null; ownerId: string | null } {
  if (v.startsWith('client:')) return { orgId: v.slice(7) || null, ownerId: null };
  if (v.startsWith('merchant:')) return { orgId: null, ownerId: v.slice(9) || null };
  return { orgId: null, ownerId: null };
}
