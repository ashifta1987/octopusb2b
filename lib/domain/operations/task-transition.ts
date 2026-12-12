// Pure workflow rules; not an authorization boundary or a database writer.
export const taskStates = ["pending", "ready", "in_progress", "blocked", "completed", "cancelled"] as const;
export type TaskState = (typeof taskStates)[number];
export type TaskTransition = {
  current: TaskState;
  next: TaskState;
  version: number;
  expectedVersion: number;
  dependenciesComplete: boolean;
  domainOutcomeVerified: boolean;
};
export type TransitionResult =
  | { ok: true; state: TaskState; version: number }
  | { ok: false; code: "CONFLICT" | "INVALID_TRANSITION" | "MISSING_DEPENDENCY" | "DOMAIN_OUTCOME_REQUIRED" };
const allowed: Record<TaskState, readonly TaskState[]> = {
  pending: ["ready", "cancelled"],
  ready: ["in_progress", "blocked", "cancelled"],
  in_progress: ["blocked", "completed", "cancelled"],
  blocked: ["ready", "cancelled"],
  completed: [],
  cancelled: [],
};
export function transitionTask(input: TaskTransition): TransitionResult {
  if (!Number.isSafeInteger(input.version) || input.version < 0 ||
      input.version >= Number.MAX_SAFE_INTEGER || input.expectedVersion !== input.version) {
    return { ok: false, code: "CONFLICT" };
  }
  if (!allowed[input.current]?.includes(input.next)) {
    return { ok: false, code: "INVALID_TRANSITION" };
  }
  if (["ready", "in_progress", "completed"].includes(input.next) && !input.dependenciesComplete) {
    return { ok: false, code: "MISSING_DEPENDENCY" };
  }
  if (input.next === "completed" && !input.domainOutcomeVerified) {
    return { ok: false, code: "DOMAIN_OUTCOME_REQUIRED" };
  }
  return { ok: true, state: input.next, version: input.version + 1 };
}
