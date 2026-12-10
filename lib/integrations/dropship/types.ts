/** One thing that must be true before Octopus Dropship can take and fulfil an order. */
export type ReadinessCheck = {
  key: string;
  /** Shown to staff on the integrations card, in plain words. */
  label: string;
  ok: boolean;
  /** A failed blocking check means an order cannot be taken or fulfilled; a non-blocking one is a warning. */
  blocking: boolean;
  /** What was actually counted, so the result can be acted on without opening the database. */
  detail: string;
};

export type DropshipReadiness = {
  /** True when every blocking check passed. Warnings do not fail the test. */
  ok: boolean;
  summary: string;
  checks: ReadinessCheck[];
};
