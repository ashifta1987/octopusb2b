begin;
do $test$
declare
  hk uuid := (select id from public.legal_entities where code='HK-SANFORD');
  ae uuid := (select id from public.legal_entities where code='AE-SANFORD');
  p timestamptz := '2097-06-01 12:00:00+00';
  a text; h text; h2 text;
begin
  if hk is null or ae is null then raise exception 'Missing fixture issuers'; end if;
  a:=public.next_document_number('proforma',null,p,ae);
  h:=public.next_document_number('proforma',null,p,hk);
  h2:=public.next_document_number('proforma',null,p,hk);
  if a !~ '^PF-2097-[0-9]{6}$' or h !~ '^PF-HK-2097-[0-9]{6,}$' or h=h2 or a=h then
    raise exception 'Numbering failed'; end if;
end;
$test$;
select 'PASS: distinct issuer numbers and sequential Hong Kong references' as result;
rollback;
