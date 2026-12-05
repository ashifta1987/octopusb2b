// Self-collect (migration 296): buyer-arranged carriage, FCA Octopus warehouse. Collection orders get no label and no
// freight pallet (the database refuses both: COLLECTION_NO_LABEL); they are handed over at Warehouse OS → Collections.
// Shared types and wording; no supplier name, supplier SKU or factory address ever appears here.
import type { createClient } from '@/lib/supabase/server';

type Sb = Awaited<ReturnType<typeof createClient>>;

export const COLLECTION_BADGE = 'Collection — no label';
export const COLLECTION_NO_LABEL_REASON = 'Collection order: the buyer’s carrier collects it at the warehouse — no label is printed. Hand it over under Collections.';
export const COLLECTION_HANDOVER_NOTE = 'Hand over to the buyer’s carrier — no label is printed for collection orders. Liability passes to the carrier at hand-over.';
export const COLLECTION_OVERDUE = 'Not collected after 14 days';

export type CollectionStatus = 'ready' | 'booked' | 'collected' | 'cancelled';
export type CollectionRow = {
  id: string; status: CollectionStatus; warehouse_code: string; order_number: string | null; wh_order_code: string | null; wh_status: string | null;
  ready_at: string | null; collection_date: string | null; carrier_name: string | null; carrier_ref: string | null; collected_by_name: string | null;
  released_at: string | null; overdue: boolean;
};

export const COLLECTION_STATUS: Record<CollectionStatus, [string, 'ok' | 'warn' | 'info' | 'neutral']> = {
  ready: ['Ready · not booked', 'warn'], booked: ['Booked', 'info'], collected: ['Collected', 'ok'], cancelled: ['Cancelled', 'neutral'],
};

/** Proof of hand-over: a photo or a signed note. The bucket accepts these four types up to 8 MB. */
export const PROOF_MAX_BYTES = 8 * 1024 * 1024;
export const PROOF_EXT: Record<string, 'jpg' | 'png' | 'webp' | 'pdf'> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
};

/** Proof path in the private wh-collection-proofs bucket: <WH>/<WO-code>/<uuid>.<ext> (the upload policy checks this shape). */
export function collectionProofPath(warehouse: string, orderCode: string, uuid: string, mime: string): string | null {
  const ext = PROOF_EXT[mime];
  if (!ext || !/^[A-Z]{2,4}-[0-9]{2}$/.test(warehouse) || !/^WO-[0-9]{6,}$/.test(orderCode) || !/^[0-9a-f-]{36}$/.test(uuid)) return null;
  return `${warehouse}/${orderCode}/${uuid}.${ext}`;
}

/** A row the warehouse can hand over now: ready or booked, and the warehouse order is packed. */
export const canHandOver = (r: Pick<CollectionRow, 'status' | 'wh_status' | 'wh_order_code'>) =>
  (r.status === 'ready' || r.status === 'booked') && r.wh_status === 'packed' && Boolean(r.wh_order_code);

/** The collections board (wh_collections_board): every collection order past payment the person's warehouses see. */
export async function loadCollections(sb: Sb, warehouse: string | null): Promise<CollectionRow[]> {
  const { data, error } = await sb.rpc('wh_collections_board', { p_warehouse: warehouse });
  if (error) throw new Error(`Could not load collections: ${error.message}`);
  return (data ?? []) as CollectionRow[];
}

/**
 * Warehouse order codes collected by the buyer's carrier. A collection order turns 'ready' when it is packed, so every
 * collection order that reaches labelling is on the board. Read failures return none (the database still refuses labels).
 */
export async function collectionOrderCodes(sb: Sb, warehouse: string | null): Promise<string[]> {
  const rows = await loadCollections(sb, warehouse).catch(() => [] as CollectionRow[]);
  return rows.filter((r) => r.wh_order_code && r.status !== 'cancelled').map((r) => r.wh_order_code as string);
}
