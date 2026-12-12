# Departmental workflow release candidate

Base commit `adf8c66`. Scope is the mother application. Keep commercial launch on hold.

| Source | Disposition |
| --- | --- |
| #51 | Excluded. The prototype has a different pending transition and version contract. The deployed database functions remain authoritative. |
| #52, #53, #54 | Already in the base history. Do not apply again. |
| #80, #82, #86 | Combined from 91f4a49, 389690e and 27c4e10. Review the candidate as one change. |
| #83, #84 | Both used version 397. Warehouse packing stays at 397. Manual journal and its rollback move to 398. |

## Staging evidence

The combined departmental contract and the six warehouse SQL suites passed in rollback transactions. The manual journal function was absent on staging. Its installation, anonymous denial, authenticated execute grant and removal were checked in one rolled-back transaction. No journal was posted.

The remote migration history uses execution timestamps and includes grouped scripts, including the pricing and freight changes for 377–379. A filename comparison cannot establish database parity. Do not replay the full directory or rewrite remote history. The existing 001a bootstrap script still needs separate clean-install verification.

## Before promotion

1. Check migration history and the installed manual journal function on the target. If either 397 or 398 has a different meaning there, reconcile the target history before applying anything. Verify journal posting and reversal with synthetic entries in isolation.
2. Complete the environment checks and signed-in rehearsal in [the launch checklist](SOURCING-LAUNCH.md). Include the live-versus-staging routine differences documented there.
3. After the candidate merges, confirm each included change against main before retiring its draft. Preserve the excluded prototype for review.
