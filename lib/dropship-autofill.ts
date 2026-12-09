/**
 * Tier 1 of the Sourcing → Dropship auto-fill: how one physical field is decided. Client-safe.
 *  - Sourcing value readable → it is used ("from Sourcing").
 *  - Unreadable / empty, and the product's shared item_master already holds a value (live quotes use it) → that value is
 *    KEPT and the reason is shown — never blanked silently.
 *  - Unreadable / empty and nothing held → BLANK (null). An unreadable value is shown as "couldn't read from Sourcing:
 *    <raw>" and never becomes a number.
 */
import type { Parsed } from '@/lib/sourcing-parse';

export type Tier1Field<T> = { value: T | null; state: 'sourcing' | 'kept' | 'none'; raw: string | null; message: string | null };

export function tier1Field<T>(p: Parsed<T>, current: T | null): Tier1Field<T> {
  if (p.state === 'ok') return { value: p.value, state: 'sourcing', raw: p.raw, message: null };
  const raw = p.state === 'unreadable' ? p.raw : null;
  const why = p.state === 'unreadable' ? `couldn't read from Sourcing: ${p.raw}` : 'not set in Sourcing';
  if (current != null) return { value: current, state: 'kept', raw, message: `${why} — kept the current value` };
  return { value: null, state: 'none', raw, message: p.state === 'unreadable' ? why : null };
}

/**
 * What the product editor sends as `hs_code` on save. Client-safe, pure, and the counterpart of the contract documented
 * on `physHs` in app/office/dropship/actions.ts.
 *
 * While a Sourcing link owns the field the input is disabled, so its value is only ever the code read from Sourcing when
 * the page loaded. Sending that back would make a stale page overwrite a newer code at source — which is how a verified
 * six-digit code was once reverted to its four-digit heading. `undefined` means "not stated here": the server then uses
 * the code it reads from Sourcing at save time.
 *
 * A code a person typed, or a suggestion they accepted, must still travel — ds_hs_accept_suggestion records the pick and
 * returns the code but does not write item_master, so the save is the only path to it. With no link the editor's field is
 * the only source, so it is always sent (an empty one as null, which clears the code).
 */
export function hsCodeForSave(a: { sourcingOwned: boolean; editedHere: boolean; value: string }): string | null | undefined {
  if (a.sourcingOwned && !a.editedHere) return undefined;
  return a.value.trim() || null;
}
