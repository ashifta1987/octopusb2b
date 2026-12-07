-- 310 · Live freight quotes: the time budget for a carrier's live price is a setting, so a slow carrier is survived by changing
-- it (Admin, set_setting — audited) instead of shipping a deploy. Read by POST /api/logistics/quotes (staff can read
-- site_settings under the existing settings_public_read policy; no policy changed). Absent or outside 1,000–20,000 ms the code
-- uses LIVE_TIMEOUT_MS (lib/logistics/quotes.ts). Value measured 7 Dec 2026 from bom1 against YunExpress FS01: p50 1,405 ms,
-- p95 3,147 ms, max 3,806 ms on a normal window; a multi-minute period earlier that day exceeded 4,000 ms.
-- Additive only: one row, no new function (so no grants), existing value kept if an admin already set it.
insert into public.site_settings (key, value, description, is_public)
values (
  'logistics.live_quote_timeout_ms',
  '9000'::jsonb,
  'Live carrier quote budget in milliseconds (1000–20000). Raise it when a carrier is slow; integration_logs shows "no answer (timed out after N ms)" when it is too low.',
  false
)
on conflict (key) do nothing;
