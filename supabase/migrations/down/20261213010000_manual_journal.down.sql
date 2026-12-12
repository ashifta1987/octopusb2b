-- Down for 20261213010000: drop the manual-journal door. post_journal is untouched by that migration, so nothing else changes.
-- Journals already posted through it stay: they are ordinary journals on stream 'manual'.
drop function if exists public.office_post_manual_journal(text, jsonb, text);
