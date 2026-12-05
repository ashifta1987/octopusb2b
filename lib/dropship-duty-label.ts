// Owner wording (migration 308, duty module removed): Octopus never calculates or charges duty. On DDP routes the
// carrier (our shipping partner) pays duty and import tax and it is included in the shipping price. Client-safe.
/** Long form: under the Routes table and anywhere "duty handled by the carrier" was shown (merchant + staff, both trees). */
export const DUTY_INCLUDED_NOTE =
  'Duty and import tax are paid by our shipping partner and included in the shipping price; Octopus does not calculate or charge them separately.';
/** Short form where space is tight. */
export const DUTY_INCLUDED_SHORT = 'Included in the shipping price';
