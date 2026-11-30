-- Incremental delivery already verifies the exact Exchange queue rows. It must
-- never turn a single edit, an expiring certificate, or a stale retry into a
-- whole-directory verification. The dedicated overnight full job owns that
-- work. No certificate, queue row, template, audit receipt or TTL is changed.
set local lock_timeout = '3s';
set local statement_timeout = '10s';

do $preflight$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid =
        pg_catalog.to_regprocedure('public.get_outlook_template_recipient_refresh_state(uuid)'))
      is distinct from '8343af4bc9b71bffbae0dfcb495cf8e0' then
    raise exception 'OUTLOOK_INCREMENTAL_POLICY_DRIFT: unexpected refresh decision' using errcode='55000';
  end if;
  if (select md5(prosrc) from pg_catalog.pg_proc where oid =
        pg_catalog.to_regprocedure('public.acquire_outlook_exchange_sync_lock(uuid,text,integer)'))
      is distinct from '21bc937c4e763d7cc1aea05759de891c' then
    raise exception 'OUTLOOK_INCREMENTAL_POLICY_DRIFT: unexpected lease admission' using errcode='55000';
  end if;
end;
$preflight$;

-- The final scheduled backup starts at 05:02 HKT and has 20 minutes
-- (22-minute lease). The dedicated Exchange run starts at 06:10 HKT.
-- Apply the time limit at *admission* only: never abort a valid in-flight full
-- job or its bounded retries because the clock crossed the end of the window.
create function private.outlook_full_start_in_window(p_at timestamptz)
returns boolean language sql stable strict security invoker set search_path = ''
as $$
  select (p_at at time zone 'Asia/Hong_Kong')::time >= time '06:00'
     and (p_at at time zone 'Asia/Hong_Kong')::time < time '08:00';
$$;
revoke all on function private.outlook_full_start_in_window(timestamptz) from public,anon,authenticated,service_role;

create or replace function public.acquire_outlook_exchange_sync_lock(
  p_run_id uuid, p_sync_mode text, p_lease_minutes integer default 30
) returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  acquired boolean;
  mode text := coalesce(nullif(p_sync_mode,''),'incremental');
begin
  if p_run_id is null then raise exception 'p_run_id is required'; end if;
  if mode='full' and not private.outlook_full_start_in_window(clock_timestamp()) then
    -- A lost response may be replayed without extending an existing lease.
    if exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
      and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then return true; end if;
    raise exception 'OUTLOOK_FULL_OUTSIDE_WINDOW: new full runs are accepted only from 06:00 to 08:00 Hong Kong time.' using errcode='55000';
  end if;
  insert into public.outlook_exchange_sync_lock as current_lock
    (lock_name,run_id,sync_mode,acquired_at,heartbeat_at,expires_at)
  values ('addressbook',p_run_id,mode,clock_timestamp(),clock_timestamp(),
    clock_timestamp()+make_interval(mins=>greatest(5,least(coalesce(p_lease_minutes,30),180))))
  on conflict (lock_name) do update set run_id=excluded.run_id, sync_mode=excluded.sync_mode,
    acquired_at=excluded.acquired_at, heartbeat_at=excluded.heartbeat_at, expires_at=excluded.expires_at
  where current_lock.expires_at<=clock_timestamp()
    or (current_lock.run_id=excluded.run_id and current_lock.sync_mode=excluded.sync_mode)
  returning true into acquired;
  return coalesce(acquired,false);
end;
$$;

create or replace function public.get_outlook_template_recipient_refresh_state(p_run_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
set statement_timeout = '20s'
as $$
declare
  settled boolean;
  certificate record;
begin
  if p_run_id is null or not exists (
    select from public.outlook_exchange_sync_lock
    where lock_name='addressbook' and run_id=p_run_id and sync_mode='incremental'
      and expires_at > clock_timestamp()
  ) then
    raise exception 'OUTLOOK_REFRESH_LEASE_REQUIRED: the current incremental run must own a live lease.' using errcode='P0001';
  end if;
  select not exists (select from public.outlook_exchange_sync_queue
    where status in ('pending','processing','failed')) into settled;
  select run_id,source_fingerprint,certified_at into certificate
    from public.outlook_exchange_sync_certifications order by certified_at desc, run_id desc limit 1;
  -- This is an admission decision, NOT an integrity or freshness receipt.
  -- Preserve the published worker's v1 scope vocabulary and nullable fields.
  return jsonb_build_object(
    'schema','fcuno.outlook-template-recipient-refresh-state/v1',
    'runId',p_run_id,'executionMode','incremental','verificationScope','full',
    'mode','none','queueSettled',settled,'reasons',case when settled
      then jsonb_build_array('full-verification-overnight-only')
      else jsonb_build_array('queue-not-settled','full-verification-overnight-only') end,
    'certificationRunId',certificate.run_id,'sourceFingerprint',lower(certificate.source_fingerprint),
    'certifiedAt',certificate.certified_at);
end;
$$;

-- Fence callers that already received the previous "full" decision. Check
-- before parsing snapshot bytes, locking source tables or invoking a verifier.
-- An already committed certificate may still return its original receipt.
-- Patch exact installed bodies in place so OIDs, grants, settings, and the
-- existing full job's validators, replay checks and time budgets are retained.
do $fence$
declare
  target record;
  proc_oid oid;
  old_body text;
  old_definition text;
begin
  for target in select * from (values
    ('public.stage_outlook_exchange_projection_snapshot(text,text,jsonb,jsonb,text)',
     'a981d559d5b102a11806d6c270ab6362','  if nullif(p_projection_canonical_json,',
     $guard$  if p_verification_summary ->> 'executionMode' is distinct from 'full'
        or not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
          and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: a current full run is required to stage the directory.' using errcode='55000';
      end if;
$guard$),
    ('public.stage_outlook_exchange_raw_source_snapshot(uuid,bigint,timestamptz,text)',
     '79394dcbd3003ad51b0604ebf172e44a','  if p_run_id is null',
     $guard$  if not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
        and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: a current matching full run is required to stage source data.' using errcode='55000';
      end if;
$guard$),
    -- Older worker RPCs remain callable for compatibility. An exact existing
    -- receipt can still be replayed; a new run cannot use them as a side door.
    ('public.certify_staged_full_outlook_exchange_truth(uuid,bigint,timestamptz,text,text,jsonb,jsonb,jsonb,text)',
     '5b795351fc791a20c28c370ad89f3c49','  select snapshot.* into projection_snapshot',
     $guard$  if not exists (select from public.outlook_exchange_sync_certifications where run_id=p_run_id)
        and not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
          and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: staged certification requires the matching full run.' using errcode='55000';
      end if;
$guard$),
    ('public.certify_full_outlook_exchange_truth(uuid,bigint,timestamptz,text,text,jsonb,jsonb,text)',
     '303905cdd4376eaae6a4a5c58194b83b','  if not public.outlook_exchange_worker_supports_group_smtp(',
     $guard$  if not exists (select from public.outlook_exchange_sync_certifications where run_id=p_run_id)
        and not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
          and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: legacy certification requires the matching full run.' using errcode='55000';
      end if;
$guard$),
    ('public.certify_full_outlook_exchange_sync_queue(uuid,bigint,timestamptz,text)',
     '75e3c5f8b6cb7c4e6f0513c8f46290f4','  -- Lock source tables before the outbox.',
     $guard$  if not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
        and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: a new queue certificate requires the matching full run.' using errcode='55000';
      end if;
$guard$),
    -- The earlier decision could also request a rebuild from the *previous*
    -- certificate, without asking for new Exchange evidence. Fence that path
    -- before the shared template-write lock or parsing the old snapshot.
    ('public.reconcile_outlook_templates_with_certification_batch(uuid,text,integer)',
     '7d2104825a481b83e5e14cb99027287b','  perform pg_advisory_xact_lock(',
     $guard$  if not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
        and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: template batch rebuild requires the matching full run.' using errcode='55000';
      end if;
$guard$),
    ('public.reconcile_outlook_templates_with_certification(uuid,text)',
     '83860760034f9c534cda8c8550644922','  perform pg_catalog.pg_advisory_xact_lock(',
     $guard$  if not exists (select from public.outlook_exchange_sync_lock where lock_name='addressbook'
        and run_id=p_run_id and sync_mode='full' and expires_at>clock_timestamp()) then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: whole-template rebuild requires the matching full run.' using errcode='55000';
      end if;
$guard$),
    ('private.certify_staged_outlook_truth_and_activate(text,uuid,bigint,timestamptz,text,text,jsonb,jsonb,jsonb,text)',
     'fcf22c7423689737e936f64cb013f653','    -- Lease -> source -> queue -> ledger',
     $guard$    if p_execution_mode is distinct from 'full' then
        raise exception 'OUTLOOK_FULL_OVERNIGHT_ONLY: incremental delivery cannot publish a full certificate.' using errcode='55000';
      end if;
$guard$)
  ) as guards(signature,expected,anchor,insertion)
  loop
    proc_oid := pg_catalog.to_regprocedure(target.signature);
    select prosrc,pg_catalog.pg_get_functiondef(oid) into old_body,old_definition
      from pg_catalog.pg_proc where oid=proc_oid;
    if md5(old_body) is distinct from target.expected
      or (length(old_body)-length(replace(old_body,target.anchor,''))) / length(target.anchor) <> 1 then
      raise exception 'OUTLOOK_INCREMENTAL_POLICY_DRIFT: unexpected body for %',target.signature using errcode='55000';
    end if;
    execute replace(old_definition,target.anchor,target.insertion || target.anchor);
  end loop;
  if not pg_catalog.has_function_privilege(
    (select proowner from pg_catalog.pg_proc where oid='public.acquire_outlook_exchange_sync_lock(uuid,text,integer)'::regprocedure),
    'private.outlook_full_start_in_window(timestamptz)', 'EXECUTE') then
    raise exception 'OUTLOOK_INCREMENTAL_POLICY_DRIFT: lease owner cannot evaluate the admission window' using errcode='55000';
  end if;
end;
$fence$;
