-- Undo 276: put the 4PX Shopify tracking name back to NULL, only if it still holds the value 276 set.

update public.carrier_tracking_names
   set company_name = null
 where carrier = '4px'
   and platform = 'shopify'
   and company_name = 'Other';
