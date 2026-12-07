'use server';

import { revalidatePath } from 'next/cache';
import { toCents } from '@/lib/format';
import { requireFeesRatesDutyStaff } from '@/lib/dropship-staff';
import { createClient } from '@/lib/supabase/server';

/** Release 1 · EA-1: fee versions (staff). Rate cards moved to /office/shipping/rates (design v2; was /office/dropship/rates). Every rule is enforced again in the database. */
export type EaResult<T = undefined> = { ok: boolean; error?: string; code?: string; message?: string; data?: T };

function dbError(msg: string): EaResult<never> {
  const m = msg.match(/^([A-Z0-9_]+):?\s*(.*)$/);
  return m ? { ok: false, code: m[1], error: m[2] || msg } : { ok: false, error: msg };
}
const PATH = '/office/warehouse/fees';
const money = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  return /^\d+(\.\d{1,2})?$/.test(s) ? toCents(s) : null;
};
const intOrNull = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : /^\d+$/.test(s) ? Number(s) : NaN;
};

export async function proposeFeeVersionAction(fd: FormData): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const first = money(fd.get('first'));
  const extra = money(fd.get('extra'));
  const packaging = money(fd.get('packaging') || '0');
  const storage = money(fd.get('storage') || '0');
  const brandedRaw = String(fd.get('branded') ?? '').trim();
  const branded = brandedRaw === '' ? null : money(brandedRaw);
  const tolG = intOrNull(fd.get('tol_g'));
  const tolPctRaw = String(fd.get('tol_pct') ?? '').trim();
  const tolPct = tolPctRaw === '' ? null : Number(tolPctRaw);
  const dispute = intOrNull(fd.get('dispute_days'));
  if (first == null || extra == null || packaging == null || storage == null || (brandedRaw !== '' && branded == null)) {
    return { ok: false, error: 'Enter fees in US$, e.g. 1.20.' };
  }
  if (Number.isNaN(tolG) || Number.isNaN(dispute) || (tolPct != null && (Number.isNaN(tolPct) || tolPct < 0 || tolPct > 100))) {
    return { ok: false, error: 'Tolerance: whole grams, 0–100 %, dispute window in whole days.' };
  }
  const sb = await createClient();
  const { error } = await sb.rpc('propose_fee_version', {
    p_pick_pack_first_cents: first,
    p_pick_pack_extra_cents: extra,
    p_packaging_cents: packaging,
    p_storage_per_cbm_day_cents: storage,
    p_return_handling_cents: money(fd.get('returns') || '0') ?? 0, // not on the board: carried over from the active version
    p_note: String(fd.get('note') ?? '').trim() || null,
    p_weigh_tolerance_g: tolG,
    p_weigh_tolerance_pct: tolPct,
    p_dispute_window_days: dispute,
    p_branded_packaging_cents: branded,
    p_supersede: String(fd.get('supersede') ?? '').trim() || null,
  });
  if (error) {
    // 301: an identical proposal is already waiting — say so and point at it (the id is in brackets at the end)
    const dup = error.message.match(/^DUPLICATE_PENDING:\s*(.*?)\s*\[([0-9a-f-]{36})\]\s*$/);
    if (dup) return { ok: false, code: 'DUPLICATE_PENDING', error: dup[1], data: undefined, message: dup[2] };
    return dbError(error.message);
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Proposed. A second person must approve it before it is used.' };
}

export async function activateFeeVersionAction(id: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const sb = await createClient();
  const { error } = await sb.rpc('activate_fee_version', { p_fee_version_id: id, p_note: null });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: 'Approved and active.' };
}

/** 301: the proposer withdraws their own pending proposal. */
export async function withdrawFeeVersionAction(id: string, reason?: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const sb = await createClient();
  const { error } = await sb.rpc('withdraw_fee_version', { p_fee_version_id: id, p_reason: reason?.trim() || null });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: 'Withdrawn.' };
}

/** 301: OWNER OVERRIDE — the owner activates a version they proposed; typed reason; recorded as an override everywhere. */
export async function approveFeeVersionAsOwnerAction(id: string, reason: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  if (String(reason ?? '').trim().length < 10) return { ok: false, error: 'Write why you approve this yourself (at least 10 characters).' };
  const sb = await createClient();
  const { error } = await sb.rpc('approve_fee_version_as_owner', { p_fee_version_id: id, p_reason: reason.trim(), p_no_second_approver: true });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  revalidatePath('/office/dropship', 'layout');
  return { ok: true, message: 'Active — approved as owner. The override and your reason are recorded on the version and in the audit log.' };
}

/** 301: clean up — own proposals are withdrawn, other people's are rejected; each one reported. */
export async function closeFeeVersionsBulkAction(ids: string[], reason: string): Promise<EaResult<{ id: string; version: number; result: string; reason?: string }[]>> {
  await requireFeesRatesDutyStaff(PATH);
  if (!ids.length) return { ok: false, error: 'Choose the proposals to close.' };
  if (String(reason ?? '').trim().length < 3) return { ok: false, error: 'Say why these proposals are closed.' };
  const sb = await createClient();
  const { data, error } = await sb.rpc('close_fee_versions_bulk', { p_ids: ids, p_reason: reason.trim() });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  const rows = (data ?? []) as { id: string; version: number; result: string; reason?: string }[];
  return { ok: true, data: rows, message: rows.map((r) => `v${r.version} ${r.result}${r.reason ? ` (${r.reason})` : ''}`).join(' · ') };
}

export async function rejectFeeVersionAction(id: string, reason: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const sb = await createClient();
  const { error } = await sb.rpc('reject_fee_version', { p_fee_version_id: id, p_reason: reason });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: 'Rejected.' };
}

/* ───────── DS16: shipping markup (setting dropship.shipping_markup_pct; two people — the database refuses anything else) ───────── */
export async function proposeMarkupAction(pct: string, reason: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const s = String(pct ?? '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s) || Number(s) > 100) return { ok: false, error: 'Enter a markup from 0 to 100 percent, e.g. 10 or 7.5.' };
  if (String(reason ?? '').trim().length < 3) return { ok: false, error: 'Enter the reason (3 to 500 characters).' };
  const sb = await createClient();
  const { error } = await sb.rpc('ds16_markup_propose', { p_pct: Number(s), p_reason: reason.trim() });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: 'Proposed. A different Finance approver or an admin must approve it before it is used.' };
}

export async function decideMarkupAction(id: string, approve: boolean, note: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const sb = await createClient();
  const { error } = await sb.rpc('ds16_markup_decide', { p_id: id, p_approve: approve, p_note: String(note ?? '').trim() || null });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: approve ? 'Approved. New quotes use the new markup; orders already placed keep their shipping line.' : 'Rejected.' };
}

export async function withdrawMarkupAction(id: string): Promise<EaResult> {
  await requireFeesRatesDutyStaff(PATH);
  const sb = await createClient();
  const { error } = await sb.rpc('ds16_markup_withdraw', { p_id: id });
  if (error) return dbError(error.message);
  revalidatePath(PATH);
  return { ok: true, message: 'Withdrawn.' };
}
