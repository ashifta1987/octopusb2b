import { describe, expect, it } from "vitest";
import { taskStates, transitionTask, type TaskTransition } from "./task-transition";
const input: TaskTransition = { current: "pending", next: "ready", version: 0, expectedVersion: 0, dependenciesComplete: true, domainOutcomeVerified: false };
describe("operations task lifecycle", () => {
  it("moves a pending task to ready", () => expect(transitionTask(input)).toEqual({ ok: true, state: "ready", version: 1 }));
  it("rejects stale versions", () => expect(transitionTask({ ...input, expectedVersion: 1 })).toEqual({ ok: false, code: "CONFLICT" }));
  it("rejects invalid versions", () => expect(transitionTask({ ...input, version: -1, expectedVersion: -1 })).toEqual({ ok: false, code: "CONFLICT" }));
  it("requires dependencies", () => expect(transitionTask({ ...input, dependenciesComplete: false })).toEqual({ ok: false, code: "MISSING_DEPENDENCY" }));
  it("rejects direct completion", () => expect(transitionTask({ ...input, next: "completed" })).toEqual({ ok: false, code: "INVALID_TRANSITION" }));
  it("requires authoritative outcome", () => expect(transitionTask({ ...input, current: "in_progress", next: "completed" })).toEqual({ ok: false, code: "DOMAIN_OUTCOME_REQUIRED" }));
  it("completes after verified outcome", () => expect(transitionTask({ ...input, current: "in_progress", next: "completed", domainOutcomeVerified: true })).toEqual({ ok: true, state: "completed", version: 1 }));
  it("rechecks dependencies when starting", () => expect(transitionTask({ ...input, current: "ready", next: "in_progress", dependenciesComplete: false })).toEqual({ ok: false, code: "MISSING_DEPENDENCY" }));
  it("allows blocked tasks to return to ready", () => expect(transitionTask({ ...input, current: "blocked" }).ok).toBe(true));
  for (const current of ["completed", "cancelled"] as const) {
    for (const next of taskStates) {
      it("rejects terminal transition " + current + " -> " + next, () => expect(transitionTask({ ...input, current, next }).ok).toBe(false));
    }
  }
});
