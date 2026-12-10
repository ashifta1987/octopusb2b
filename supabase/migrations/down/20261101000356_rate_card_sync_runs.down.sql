-- Down for 356 (was 352). The runs are a record of what a carrier quoted, so dropping the table loses that history; nothing
-- else reads it, and no rate card, import or policy depends on it.
drop function if exists public.list_rate_card_sync_runs(integer);
drop function if exists public.record_rate_card_sync_run(jsonb);
drop table if exists public.rate_card_sync_runs;
