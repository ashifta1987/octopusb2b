-- Undo 283 (Dropship Step 5 — Shopify connect).
-- Removes the two s5_ connect functions. c2_connect_claim is reused unchanged, so it is not touched.
-- Store connections already made stay; only new Shopify installs stop working.
-- NOTE: this SQL was first applied to staging and live on 3 Dec 2026 through Supabase's own
-- migration history (as ds_shopify_connect_step5), before it was numbered 283 here.
drop function if exists public.s5_connection_activate(uuid, text, text, text, text, text[], text, text);
drop function if exists public.s5_connect_start(text);
