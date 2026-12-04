-- Fix (5 Dec 2026): three audit CHECKs added tonight (289 wh_stock_counts, 292 dropship_image_copies, 293
-- hs_suggestion_runs) required the approver / reviewer / accepter user id to stay NOT NULL. Their foreign keys are
-- ON DELETE SET NULL, so deleting any staff user who ever approved, reviewed or accepted something failed with
-- "Database error deleting user" (found when an e2e test deleted its temporary staff user).
-- The rules stay: a decision still needs its timestamp (and the movement / code); only the user id may later become
-- NULL when that account is deleted. The functions still always record the user id. Nothing else changes.
-- Down: supabase/migrations/down/20261101000294_audit_checks_survive_user_deletion.down.sql

alter table public.wh_stock_counts drop constraint wh_stock_counts_decided;
alter table public.wh_stock_counts add constraint wh_stock_counts_decided check (
     (status = 'pending' and approved_by is null and approved_at is null and rejected_by is null and rejected_at is null and movement_id is null)
  or (status = 'approved' and approved_at is not null and movement_id is not null and rejected_by is null and rejected_at is null)
  or (status = 'rejected' and rejected_at is not null and approved_by is null and approved_at is null and movement_id is null));

alter table public.dropship_image_copies drop constraint dropship_image_copies_cleared;
alter table public.dropship_image_copies add constraint dropship_image_copies_cleared check (needs_brand_review or review_cleared_at is not null);

alter table public.hs_suggestion_runs drop constraint hs_suggestion_runs_accept_complete;
alter table public.hs_suggestion_runs add constraint hs_suggestion_runs_accept_complete check (
     (accepted_index is null and accepted_by is null and accepted_at is null and accepted_code is null)
  or (accepted_index is not null and accepted_at is not null and accepted_code ~ '^[0-9]{6,10}$'));
