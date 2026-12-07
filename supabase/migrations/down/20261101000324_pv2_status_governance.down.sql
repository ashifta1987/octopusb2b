-- 324.down · Revert Pricing v2 Status, Money Helpers, RBAC, commercial_rule_versions,
-- pricing_version_events, pricing_governed_tables, and pricing_quote_freezes.

drop function if exists public.pricing_export_versions(text, text, text);
drop function if exists public.pricing_list_versions(text, text, text);
drop function if exists public.pricing_version_impact(text, uuid);
drop function if exists public.pricing_diff_versions(text, uuid, uuid);
drop function if exists public.pricing_rollback_to_version(text, uuid, text, timestamptz, text, boolean, text);
drop function if exists public.pricing_publish_version(text, uuid, boolean, text);
drop function if exists public.pricing_activate_scheduled_versions(timestamptz);
drop function if exists public.pricing_activate_version(text, uuid, text);
drop function if exists public.pricing_cancel_version(text, uuid, text);
drop function if exists public.pricing_schedule_version(text, uuid, timestamptz, text, text);
drop function if exists public.pricing_withdraw_version(text, uuid, text);
drop function if exists public.pricing_reject_version(text, uuid, text);
drop function if exists public.pricing_approve_version(text, uuid, text, timestamptz, text, boolean, boolean, text);
drop function if exists public.pricing_submit_version(text, uuid, text);
drop function if exists public.pricing_copy_version(text, uuid, jsonb, text);
drop function if exists public.pricing_update_draft(text, uuid, jsonb, text);
drop function if exists public.pricing_create_draft(text, jsonb, text, text, boolean);

drop function if exists public._pricing_log_version_event(text, uuid, text, integer, text, text, text, uuid, text, text, timestamptz, text, jsonb);
drop function if exists public._pricing_apply_payload(text, uuid, jsonb);
drop function if exists public._pricing_inspect_whitelist(text);
drop function if exists public._pricing_governed_whitelist(text);

drop function if exists public.pricing_get_quote_freeze(text, uuid);
drop function if exists public.pricing_freeze_calculation(text, uuid, text, uuid[], uuid, uuid, text, jsonb, jsonb, uuid, text, integer);
drop trigger if exists trg_guard_pricing_quote_freezes on public.pricing_quote_freezes;
drop function if exists public.guard_pricing_quote_freezes();
drop table if exists public.pricing_quote_freezes;

drop trigger if exists trg_guard_commercial_rule_versions on public.commercial_rule_versions;
drop function if exists public.guard_pricing_governed_version();
drop trigger if exists trg_guard_pricing_version_events on public.pricing_version_events;
drop function if exists public.guard_pricing_version_events();
drop table if exists public.pricing_version_events;
drop table if exists public.pricing_governed_tables;
drop table if exists public.commercial_rule_versions;

drop function if exists public.pricing_other_approvers();
drop function if exists public.pricing_can(text);

delete from public.role_permissions where area = 'pricing' or action in ('propose', 'publish');
delete from public.permission_areas where code = 'pricing';
alter table public.role_permissions drop constraint if exists role_permissions_action_check;
alter table public.role_permissions add constraint role_permissions_action_check
  check (action = any (array[
    'view','create','edit','delete','approve','export','backup','download',
    'request_restore','approve_restore','reply','take_over','close','reassign','configure'
  ]));

drop function if exists public.pricing_sanitise_csv_cell(text);
drop function if exists public.pricing_rate_shape_valid(public.pricing_rate_status, bigint, integer, text, bigint, bigint, boolean);
drop function if exists public.pricing_classify(bigint, public.pricing_rate_status);
drop function if exists public.pricing_convert_minor_intermediate(numeric, text, text, numeric);
drop function if exists public.pricing_apply_bp(bigint, integer, text);
drop function if exists public.pricing_minor_to_major(bigint, text);
drop function if exists public.pricing_major_to_minor(numeric, text);
drop function if exists public.pricing_calc_intermediate(numeric);
drop function if exists public.pricing_round_half_up(numeric, text);
drop function if exists public.pricing_round_half_up(numeric);
drop function if exists public.pricing_currency_exponent(text);
drop type if exists public.pricing_rate_status;
