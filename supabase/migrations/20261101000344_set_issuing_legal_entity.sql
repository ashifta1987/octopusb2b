-- Admin: change which legal entity issues documents.
--
-- The entity that appears on every quote, proforma and invoice is chosen by current_legal_entity_id()
-- (migration 206): the newest entity that is status='active' AND is_default AND active_from <= now,
-- unless site_settings 'legal_entity.switch_schedule' names one with an effective_at in the past.
--
-- saveUpcomingLegalEntityAction creates entities with `is_default: false, status: 'upcoming'` and the
-- comment "Never auto-switch default; accountant switch happens explicitly" — but nothing anywhere
-- performed that explicit switch. The UI could create an entity it could never promote, so the issuing
-- entity could only be moved by hand in the database. This is the missing half.
--
-- Switching changes whose name, registration number, address and tax position appear on every document
-- a customer ever receives, so this function:
--   * requires a company-wide admin with a recent step-up, mirroring the legal_entities_write policy
--     (is_admin() and staff_aal_ok()) rather than relying on it — the function is SECURITY DEFINER
--   * requires a written reason, kept in the audit row
--   * reports the things that would print wrong on a document and refuses until they are acknowledged.
--     The important one is NO_BANK_ACCOUNT: accountFor() in lib/bank-accounts.ts prefers an account
--     belonging to the issuing entity but FALLS BACK to any active account in the same currency, so an
--     entity with no account of its own silently prints another company's bank details — an invoice from
--     one company directing payment to a different company's account. It fails silently, which is why
--     it is surfaced here rather than left to be noticed on a real invoice.
--   * leaves exactly one default. There is no unique index on is_default, and with two defaults
--     current_legal_entity_id() silently picks whichever has the later active_from.
--   * clears any scheduled switch, so the table is the single source of truth afterwards and a stale
--     schedule cannot quietly override the change later.
--
-- Additive: new function only. No policy, column or existing function is touched.

create or replace function public.set_issuing_legal_entity(
  p_entity uuid,
  p_reason text,
  p_acknowledge boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ent public.legal_entities;
  v_prev public.legal_entities;
  v_warnings jsonb := '[]'::jsonb;
  v_prev_active_from timestamptz;
  v_cleared_schedule boolean := false;
begin
  if auth.uid() is null or not (public.is_admin() and public.staff_aal_ok()) then
    raise exception 'FORBIDDEN: Only a company-wide admin with a recent sign-in check can change the issuing entity.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'REASON_REQUIRED: Say why the issuing entity is changing — it is kept with the audit record.';
  end if;

  select * into v_ent from public.legal_entities where id = p_entity;
  if v_ent.id is null then
    raise exception 'NOT_FOUND: That legal entity does not exist.';
  end if;
  if v_ent.status = 'archived' then
    raise exception 'ARCHIVED_ENTITY: % is archived. Reactivate it before it can issue documents.', v_ent.code;
  end if;

  select * into v_prev from public.legal_entities where id = public.current_legal_entity_id(now());
  if v_prev.id = v_ent.id then
    return jsonb_build_object('ok', true, 'unchanged', true,
      'message', format('%s already issues documents.', v_ent.legal_name));
  end if;

  -- Things that would be wrong or missing on a document issued by this entity.
  if not exists (
    select 1 from public.company_bank_accounts b
     where b.active and b.legal_entity_id = v_ent.id and b.currency = v_ent.default_currency
  ) then
    v_warnings := v_warnings || jsonb_build_object(
      'code', 'NO_BANK_ACCOUNT',
      'message', format('%s has no active %s bank account. Documents would show another entity''s bank details, so the invoice would ask the customer to pay a different company.',
                        v_ent.legal_name, v_ent.default_currency));
  end if;
  if coalesce(btrim(v_ent.registration_no), '') = '' then
    v_warnings := v_warnings || jsonb_build_object('code', 'NO_REGISTRATION_NO',
      'message', format('%s has no registration or licence number; documents would omit it.', v_ent.legal_name));
  end if;
  if coalesce(btrim(v_ent.address), '') = '' then
    v_warnings := v_warnings || jsonb_build_object('code', 'NO_ADDRESS',
      'message', format('%s has no registered address; documents would omit it.', v_ent.legal_name));
  end if;
  if coalesce(btrim(v_ent.phone), '') = '' then
    v_warnings := v_warnings || jsonb_build_object('code', 'NO_PHONE',
      'message', format('%s has no telephone number; documents would omit it.', v_ent.legal_name));
  end if;

  if jsonb_array_length(v_warnings) > 0 and not coalesce(p_acknowledge, false) then
    return jsonb_build_object('ok', false, 'code', 'NEEDS_ACKNOWLEDGEMENT',
      'from', v_prev.code, 'to', v_ent.code, 'warnings', v_warnings,
      'message', 'Read what would be wrong on a document, then confirm to switch anyway.');
  end if;

  v_prev_active_from := v_ent.active_from;

  update public.legal_entities
     set is_default = false, updated_at = now()
   where is_default and id <> p_entity;

  -- status must be 'active' and active_from must be in the past for current_legal_entity_id() to pick it;
  -- a future active_from is pulled back to now and the original kept in the audit row.
  update public.legal_entities
     set is_default = true,
         status = 'active',
         active_from = least(active_from, now()),
         updated_at = now()
   where id = p_entity;

  update public.site_settings
     set value = 'null'::jsonb
   where key = 'legal_entity.switch_schedule' and value is distinct from 'null'::jsonb;
  v_cleared_schedule := found;

  perform public.write_audit('legal_entity.issuer_changed', 'legal_entities', p_entity::text,
    jsonb_build_object(
      'from_code', v_prev.code, 'from_name', v_prev.legal_name,
      'to_code', v_ent.code, 'to_name', v_ent.legal_name,
      'reason', btrim(p_reason),
      'acknowledged_warnings', v_warnings,
      'active_from_was', v_prev_active_from,
      'status_was', v_ent.status,
      'cleared_scheduled_switch', v_cleared_schedule));

  return jsonb_build_object('ok', true, 'from', v_prev.code, 'to', v_ent.code,
    'warnings', v_warnings, 'cleared_scheduled_switch', v_cleared_schedule,
    'message', format('%s now issues documents.', v_ent.legal_name));
end $$;

comment on function public.set_issuing_legal_entity(uuid, text, boolean) is
  'Admin: make a legal entity the issuer of quotes, proformas and invoices. Admin + step-up, written reason, '
  'warns (and refuses until acknowledged) when the entity would print missing or another company''s details. '
  'Leaves exactly one default and clears any scheduled switch. Audit: legal_entity.issuer_changed.';

-- Private unless granted (CLAUDE.md, since migration 278). Signed-in admins call it; the function re-checks.
revoke all on function public.set_issuing_legal_entity(uuid, text, boolean) from public, anon;
grant execute on function public.set_issuing_legal_entity(uuid, text, boolean) to authenticated, service_role;
