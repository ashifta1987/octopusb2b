-- down 342 · drops the per-shop claim. ds_push_enqueue keeps the two extra payload fields (harmless to the old consumer);
-- restore its previous body from 20261101000240_ds6_import_editor_pricing_packing.sql if a byte-identical rollback is ever needed.
drop function if exists public.ds_push_claim_for_shop(text, text, integer);
