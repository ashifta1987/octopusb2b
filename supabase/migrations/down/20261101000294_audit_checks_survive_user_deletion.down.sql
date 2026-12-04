-- Undo 294: the strict CHECKs again (staff users who approved / reviewed / accepted can no longer be deleted).
alter table public.wh_stock_counts drop constraint wh_stock_counts_decided;
alter table public.wh_stock_counts add constraint wh_stock_counts_decided check (
       (status = 'pending' and approved_by is null and approved_at is null and rejected_by is null and rejected_at is null and movement_id is null)
    or (status = 'approved' and approved_by is not null and approved_at is not null and movement_id is not null and rejected_by is null)
    or (status = 'rejected' and rejected_by is not null and rejected_at is not null and approved_by is null and movement_id is null));
alter table public.dropship_image_copies drop constraint dropship_image_copies_cleared;
alter table public.dropship_image_copies add constraint dropship_image_copies_cleared check (needs_brand_review or (review_cleared_by is not null and review_cleared_at is not null));
alter table public.hs_suggestion_runs drop constraint hs_suggestion_runs_accept_complete;
alter table public.hs_suggestion_runs add constraint hs_suggestion_runs_accept_complete check (
     (accepted_index is null and accepted_by is null and accepted_at is null and accepted_code is null)
  or (accepted_index is not null and accepted_by is not null and accepted_at is not null and accepted_code ~ '^[0-9]{6,10}$'));
