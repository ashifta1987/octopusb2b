-- Down for 20261101000357_shopify_tracking_claim.sql: drops the two app-claim functions and the two nullable columns.
-- Shopify send_tracking tasks simply go back to waiting (c1_task_claim never took them).
drop function if exists public.c1_shopify_task_result(uuid, text, uuid, boolean, text, text);
drop function if exists public.c1_shopify_task_claim(text, text, integer);
alter table public.dropship_channel_tasks drop column if exists external_ref;
alter table public.dropship_channel_tasks drop column if exists lease_id;
