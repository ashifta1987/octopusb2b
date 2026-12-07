-- 326.down · Revert Pricing v2 Department Launch Switches & Launch Checks.

drop function if exists public.pricing_list_department_switches();
drop function if exists public.pricing_rollback_department_switch(text, text);
drop function if exists public.pricing_withdraw_department_switch(uuid, text);
drop function if exists public.pricing_reject_department_switch(uuid, text);
drop function if exists public.pricing_approve_department_switch(uuid, boolean, text, boolean, text);
drop function if exists public.pricing_propose_department_switch(text, boolean, boolean, timestamptz, text);
drop function if exists public.pricing_launch_checks(text);

drop trigger if exists trg_guard_pricing_dept_switch_requests on public.pricing_department_switch_requests;
drop function if exists public.guard_pricing_dept_switch_requests();
drop table if exists public.pricing_department_switch_requests;

drop trigger if exists trg_guard_pricing_department_switches on public.pricing_department_switches;
drop function if exists public.guard_pricing_department_switches();
drop table if exists public.pricing_department_switches;
