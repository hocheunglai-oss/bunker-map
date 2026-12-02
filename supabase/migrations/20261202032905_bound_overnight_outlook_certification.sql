-- Two consecutive overnight workers matched the directory but rolled back at
-- the old 20s commit deadline. Keep BOTH fresh byte-level history verifications,
-- every reference/lease/template guard, and the 2s lock-wait limit.
set local search_path = pg_catalog, pg_temp;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- pgcrypto's text and bytea overloads use the same pg_digest implementation.
-- On UTF8 databases a stored text value already contains the canonical UTF8
-- bytes. Hash those actual bytes, not a cached digest or a stale certificate.
-- Other database encodings retain the original, explicit UTF8 conversion.
create function private.outlook_history_payload_sha256(p_text text)
returns text language sql stable security invoker set search_path = ''
as $hash$
  select case when pg_catalog.getdatabaseencoding() = 'UTF8' then
    pg_catalog.encode(extensions.digest(coalesce(p_text,''), 'sha256'::text), 'hex')
  else public.outlook_exchange_truth_sha256(p_text) end;
$hash$;
revoke all on function private.outlook_history_payload_sha256(text)
  from public, anon, authenticated, service_role;

do $repair$
declare
  verifier constant regprocedure := 'public.verify_outlook_exchange_truth_ledger_without_group_smtp_guard()'::regprocedure;
  atomic_proc constant regprocedure := 'private.certify_staged_outlook_truth_and_activate(text,uuid,bigint,timestamptz,text,text,jsonb,jsonb,jsonb,text)'::regprocedure;
  nightly constant regprocedure := 'public.certify_staged_full_outlook_truth_and_activate_templates(uuid,bigint,timestamptz,text,text,jsonb,jsonb,jsonb,text)'::regprocedure;
  original text;
  definition text;
  modified text;
  needle text;
  sample text;
begin
  if (select md5(prosrc) from pg_proc where oid=verifier) <> 'c3caafa83cfedac10f302ee572cdd569'
    or (select md5(prosrc) from pg_proc where oid=atomic_proc) <> '6fdd682477613147f173201bc913a0ca'
    or (select md5(prosrc) from pg_proc where oid=nightly) <> '4be6d72c63bcc3b2b60f28e506462848'
    or (select count(*) from pg_proc where oid in (atomic_proc,nightly)
      and proconfig = array['search_path=pg_catalog, pg_temp','lock_timeout=2s','statement_timeout=20s']) <> 2
    or exists (select from unnest(array['anon','authenticated','service_role']) r
      where has_function_privilege(r,atomic_proc,'EXECUTE'))
  then raise exception 'Unexpected Outlook certification configuration; no changes applied.'; end if;
  foreach sample in array array[null::text,'',E'back\\slash','香港 📨',repeat('é漢',12000)] loop
    if private.outlook_history_payload_sha256(sample) is distinct from public.outlook_exchange_truth_sha256(sample)
    then raise exception 'Canonical Outlook history digest mismatch.'; end if;
  end loop;

  -- Keep the unchanged full scan, chain links, snapshot lengths, structural
  -- index validity, reference checks and deterministic first-invalid result.
  select prosrc,pg_get_functiondef(oid) into original,definition from pg_proc where oid=verifier;
  modified := original;
  foreach needle in array array[
    E'public.outlook_exchange_truth_sha256(\n        ledger.payload_canonical_json\n      )',
    'public.outlook_exchange_truth_sha256(snapshot.canonical_json)'
  ] loop
    if (length(modified)-length(replace(modified,needle,'')))/length(needle) <> 1
    then raise exception 'Unexpected Outlook byte proof implementation.'; end if;
    modified := replace(modified,needle,replace(needle,'public.outlook_exchange_truth_sha256','private.outlook_history_payload_sha256'));
  end loop;
  execute replace(definition,original,modified);

  -- The published Azure worker allows 60s for the request. Give the single
  -- admitted full job 45s, leaving transport headroom. Other RPCs and every
  -- interactive/incremental caller keep their existing time limits.
  select prosrc,pg_get_functiondef(oid) into original,definition from pg_proc where oid=atomic_proc;
  needle := 'started_at + interval ''20 seconds''';
  if (length(original)-length(replace(original,needle,'')))/length(needle) <> 1
  then raise exception 'Unexpected Outlook atomic elapsed-time fence.'; end if;
  modified := replace(original,needle,
    'started_at + (case when p_execution_mode = ''full'' then interval ''45 seconds'' else interval ''20 seconds'' end)');
  execute replace(definition,original,modified);
  -- The private helper is not an API: inherit the exact public wrapper timer.
  -- The explicit clock fence also covers callers whose timer was set earlier.
  execute format('alter function %s reset statement_timeout',atomic_proc);
  execute format('alter function %s set statement_timeout = %L',nightly,'45s');
end;
$repair$;
notify pgrst, 'reload schema';
