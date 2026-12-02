-- Normally only 06:00-08:00 HKT can admit a full job. An owner can explicitly
-- authorize one named recovery. This migration does not authorize or start a
-- job, change a schedule, or renew a certificate.
set local lock_timeout = '2s';
set local statement_timeout = '5s';
set local search_path = pg_catalog, pg_temp;

create table private.outlook_full_recovery_permits (
  run_id uuid primary key,
  approved_at timestamptz not null default clock_timestamp(),
  valid_until timestamptz not null,
  claimed_at timestamptz,
  check (valid_until > approved_at and valid_until <= approved_at + interval '15 minutes'),
  check (claimed_at is null or (claimed_at >= approved_at and claimed_at < valid_until))
);
alter table private.outlook_full_recovery_permits enable row level security;
revoke all on private.outlook_full_recovery_permits from public,anon,authenticated,service_role;

do $admission$
declare
  proc constant regprocedure := 'public.acquire_outlook_exchange_sync_lock(uuid,text,integer)'::regprocedure;
  body text;
  definition text;
  guard constant text := $old$    raise exception 'OUTLOOK_FULL_OUTSIDE_WINDOW: new full runs are accepted only from 06:00 to 08:00 Hong Kong time.' using errcode='55000';$old$;
  end_line constant text := '  return coalesce(acquired,false);';
begin
  select prosrc,pg_get_functiondef(oid) into body,definition from pg_proc where oid=proc;
  if md5(body) <> '40b1106589ba93ca2f20ca018b4c2561'
    or strpos(body,guard)=0 or strpos(body,end_line)=0
  then raise exception 'Unexpected Outlook lease admission; no policy changes applied.'; end if;
  definition := replace(definition,'  acquired boolean;',E'  acquired boolean;\n  recovery_permit boolean := false;');
  definition := replace(definition,guard,$new$    select true into recovery_permit from private.outlook_full_recovery_permits p
      where p.run_id=p_run_id and p.claimed_at is null
        and p.approved_at<=clock_timestamp() and clock_timestamp()<p.valid_until
      for update;
    if recovery_permit is not true then
$new$||guard||E'\n    end if;');
  -- Only consume the permit if the normal exclusive lease actually succeeds.
  -- A competing worker or a racing expiry must never be displaced.
  definition := replace(definition,end_line,$new$  if acquired and recovery_permit then
    update private.outlook_full_recovery_permits set claimed_at=clock_timestamp()
      where run_id=p_run_id and claimed_at is null and clock_timestamp()<valid_until;
    if not found then raise exception 'OUTLOOK_FULL_RECOVERY_EXPIRED' using errcode='55000'; end if;
  end if;
$new$||end_line);
  execute definition;
end;
$admission$;
