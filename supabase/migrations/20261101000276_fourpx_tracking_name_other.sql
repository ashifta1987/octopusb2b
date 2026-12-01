-- Integration fix 6 (owner, 1 Dec 2026): white-label tracking name for 4PX on Shopify.
-- carrier_tracking_names (carrier='4px', platform='shopify') has company_name NULL with use_branded_link = true;
-- the equivalent YunExpress row reads 'Other'. Set the 4PX row to the same Octopus-safe generic value so no future
-- sender can show "4PX" to a buyer. Only touches the row while it is still NULL (a value staff set later is kept).
-- Data-only; no schema change. Direct update because c0_tracking_name_save needs a signed-in staff session.
-- Down: supabase/migrations/down/20261101000276_fourpx_tracking_name_other.down.sql

update public.carrier_tracking_names
   set company_name = 'Other'
 where carrier = '4px'
   and platform = 'shopify'
   and company_name is null;
