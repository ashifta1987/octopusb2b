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
