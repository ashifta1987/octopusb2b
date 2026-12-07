-- Undo 291: Sourcing corrections stop reaching item_master / dropship again (values already refreshed stay as they are).
drop trigger if exists trg_products_refresh_tier1 on public.products;
drop function if exists public.products_refresh_tier1();
drop function if exists public.sourcing_strict_box_cm(text);
drop function if exists public.sourcing_strict_weight_g(text);
