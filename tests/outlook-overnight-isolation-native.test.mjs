import assert from "node:assert/strict"
import test from "node:test"
import { setupAtomicEligibility, source, randomUUID, literal, json } from "./fixtures/outlook-atomic-eligibility-native.mjs"
import { fn } from "./fixtures/outlook-insertion-native.mjs"
import { createHash } from "node:crypto"

const repair = source("supabase/migrations/20261130112831_isolate_outlook_incremental_from_full_certification.sql")
const budget = source("supabase/migrations/20261023081749_bound_atomic_outlook_full_proof_budget.sql")
const apply = (f, sql) => f.owner.query("begin;" + sql + "commit;")
async function fixture(callback) {
  const f = await setupAtomicEligibility()
  try {
    await apply(f, budget)
    await f.owner.query(fn(source("supabase/migrations/20260724054502_split_outlook_certification_template_reconciliation.sql"),
      "public.certify_full_outlook_exchange_truth"))
    await callback(f)
  } finally { await f.close() }
}
const fence = /OUTLOOK_FULL_OVERNIGHT_ONLY/

// This small native fixture supplies pgcrypto's bytea overload with core
// PostgreSQL SHA-256. Its text overload below hashes real server bytes on the
// isolated UTF8 connection; the hosted C overload is checked independently.
async function prepareDecember(f) {
  await f.owner.query(`create function extensions.digest(text,text) returns bytea
    language sql immutable strict as $$ select case when $2='sha256' then pg_catalog.sha256(pg_catalog.textsend($1)) end $$;`)
  await apply(f,source("supabase/migrations/20261028042019_index_outlook_snapshot_validation.sql"))
  await apply(f,repair)
}
const december = source("supabase/migrations/20261202032905_bound_overnight_outlook_certification.sql")
const permits = source("supabase/migrations/20261202033511_admit_single_owner_approved_outlook_recovery.sql")

test("daytime recovery is owner-issued, short-lived, exact-run-only and single-use",async()=>fixture(async f=>{
  await apply(f,repair)
  await apply(f,permits)
  await f.owner.query("create or replace function private.outlook_full_start_in_window(p_at timestamptz) returns boolean language sql stable strict set search_path='' as $$ select false $$;")
  const run=randomUUID(), expired=randomUUID(),other=randomUUID()
  const count=()=>f.owner.one("select to_jsonb(count(*)) from private.outlook_full_recovery_permits;")
  assert.equal(await count(),0)
  assert.equal(await f.owner.one(`select to_jsonb(bool_or(has_table_privilege(r,'private.outlook_full_recovery_permits',p)))
    from unnest(array['anon','authenticated','service_role'])r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])p;`),false)
  await f.owner.query(`insert into private.outlook_full_recovery_permits(run_id,approved_at,valid_until) values
    (${literal(expired)},now()-interval '5 min',now()-interval '1 min'),(${literal(run)},now(),now()+interval '10 min');`)
  for(const id of [expired,other]) await assert.rejects(f.acquire(id,"full",await f.session("day-denied")),/OUTLOOK_FULL_OUTSIDE_WINDOW/)
  const used=()=>f.owner.one("select to_jsonb(claimed_at is not null) from private.outlook_full_recovery_permits where run_id="+literal(run)+";")
  assert.equal(await f.acquire(other,"incremental"),true)
  assert.equal(await f.acquire(run,"full"),false)
  assert.equal(await used(),false,"never consume a permit while another run owns the lease")
  await f.release(other)
  assert.equal(await f.acquire(run,"full"),true)
  assert.equal(await used(),true)
  const lock=()=>f.owner.one("select to_jsonb(l) from public.outlook_exchange_sync_lock l where lock_name='addressbook';")
  const first=await lock()
  assert.equal(await f.acquire(run,"full"),true)
  assert.deepEqual(await lock(),first,"acknowledging the same live lease cannot prolong it")
  await f.release(run)
  await assert.rejects(f.acquire(run,"full",await f.session("day-used")),/OUTLOOK_FULL_OUTSIDE_WINDOW/)
  assert.equal(await f.owner.one("select to_jsonb(count(*)) from public.outlook_exchange_sync_certifications;"),1,"a permit is not a certificate")
}))

test("overnight proof hashes the stored bytes afresh and never changes a certificate at install",async()=>fixture(async f=>{
  await prepareDecember(f)
  const baseline=await f.completeState()
  await apply(f,december)
  assert.deepEqual(await f.completeState(),baseline)
  for(const value of [null,"","HK 香港 📨","e\u0301 / é","\\x4142\n\t",("漢字123").repeat(5000)]) {
    const input=value===null?"null":literal(value)
    const actual=await f.owner.one(`select jsonb_build_array(public.outlook_exchange_truth_sha256(${input}),private.outlook_history_payload_sha256(${input}));`)
    const expected=createHash("sha256").update(value??"","utf8").digest("hex")
    assert.deepEqual(actual,[expected,expected])
  }
  assert.equal(await f.owner.one("select to_jsonb(bool_or(has_function_privilege(r,'private.outlook_history_payload_sha256(text)','execute'))) from unnest(array['anon','authenticated','service_role']) r;"),false)
  const verify=()=>f.worker.one("select public.verify_outlook_exchange_truth_ledger();")
  assert.equal((await verify()).valid,true)
  const seq=await f.owner.one("select to_jsonb(min(ledger_sequence)) from public.outlook_exchange_truth_ledger;")
  await f.owner.query(`update public.outlook_exchange_truth_ledger set payload_canonical_json=payload_canonical_json||' ' where ledger_sequence=${seq};`)
  const bad=await verify()
  assert.equal(bad.ledgerValid,false)
  assert.equal(bad.firstInvalidLedgerSequence,seq)
}))

test("only the admitted nightly job can finish a genuine proof beyond the old 20s deadline", {timeout:95000},async()=>fixture(async f=>{
  await f.changed()
  await prepareDecember(f)
  await f.release()
  const run=randomUUID()
  await f.owner.query("create or replace function private.outlook_full_start_in_window(p_at timestamptz) returns boolean language sql stable strict set search_path='' as $$ select true $$;")
  assert.equal(await f.acquire(run,"full"),true)
  const packet=await f.packet(run,"full")
  // Delay only this isolated transaction, after real row checks. No production
  // probes, test certificates or relaxed validation are involved.
  await f.owner.query(`create function private.synthetic_overnight_delay() returns trigger language plpgsql as $$ begin perform pg_sleep(20.5);return null;end $$;
    create trigger zzz_overnight_delay after update on public.email_templates for each statement execute function private.synthetic_overnight_delay();`)
  const before=await f.completeState()
  const call=async(seconds)=>{
    const worker=await f.session("night-budget-"+seconds)
    await worker.query("set statement_timeout="+literal(seconds+"s")+";")
    return f.commitProof(packet,{atomicFull:true,session:{one:(sql)=>worker.one(sql,{timeoutMs:30000}),query:(sql)=>worker.query(sql,{timeoutMs:30000})}})
  }
  await assert.rejects(call(20),err=>err.code==="57014")
  assert.deepEqual(await f.completeState(),before)
  await apply(f,december)
  const conf=await f.owner.one(`select jsonb_object_agg(proname,to_jsonb(proconfig)) from pg_proc where proname in
    ('certify_staged_read_only_outlook_exchange_truth','certify_staged_full_outlook_truth_and_activate_templates','certify_staged_outlook_truth_and_activate');`)
  assert.ok(conf.certify_staged_read_only_outlook_exchange_truth.includes("statement_timeout=20s"))
  assert.ok(conf.certify_staged_full_outlook_truth_and_activate_templates.includes("statement_timeout=45s"))
  assert.ok(conf.certify_staged_outlook_truth_and_activate.includes("lock_timeout=2s"))
  // The fixture's little lease is deliberately kept alive for this slow run.
  await f.owner.query("update public.outlook_exchange_sync_lock set expires_at=clock_timestamp()+interval '2 minutes' where run_id="+literal(run)+"::uuid;")
  const result=await call(45)
  assert.equal(result.certified,true)
  assert.equal(result.atomicTemplateActivation,true)
  assert.equal(result.executionMode,"full")
  assert.equal((await f.owner.one("select recipient_resolution#>'{refs,to,0}' from public.email_templates where id='template';")).resolvedAddress,"changed@example.invalid")
  await f.release(run)
  const final=await f.completeState()
  assert.equal((await call(45)).idempotent,true)
  assert.deepEqual(await f.completeState(),final)
}))

test("a single delivered edit no longer triggers a full scan, new certificate, or all-template activation", async () => fixture(async f => {
  const stalePacket = await f.changed()
  assert.equal((await f.refresh()).mode, "full", "must first reproduce the production regression")
  const before = await f.completeState()
  await apply(f, repair)
  assert.deepEqual(await f.completeState(), before, "migration must not edit business data or proof")
  // Fail loudly if even the decision path consults a full-history verifier.
  await f.owner.query(`create or replace function public.verify_outlook_exchange_truth_ledger()
    returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pg_temp
    as $$ begin raise exception 'UNEXPECTED_FULL_SCAN'; end; $$;`)
  const state = await f.refresh()
  assert.equal(state.mode, "none")
  assert.equal(state.queueSettled, true)
  assert.deepEqual(state.reasons, ["full-verification-overnight-only"])
  assert.equal(state.certificationRunId, f.baselineProof.result.runId)
  await assert.rejects(f.commitProof(stalePacket, {session: await f.session("old-hourly-request")}), fence)
  await assert.rejects(f.commitProof(stalePacket, {hourly:false,session: await f.session("direct-staged-request")}), fence)
  const legacy = await f.session("legacy-full-request")
  await assert.rejects(legacy.query(`select public.certify_full_outlook_exchange_truth(
    ${literal(f.run)}::uuid,0,null,'bad','not-json','{}','{}','test');`), fence)
  const wrong = await f.session("wrong-lease")
  await assert.rejects(f.refresh(randomUUID(), wrong), /OUTLOOK_REFRESH_LEASE_REQUIRED/)
  assert.deepEqual(await f.completeState(), before)
}))

test("a stale hourly worker cannot stage either snapshot, even if it labels the projection full", async () => fixture(async f => {
  const p = await f.changed()
  await apply(f, repair)
  const before = await f.completeState()
  const raw = await f.session("raw-stage"), projection = await f.session("projection-stage")
  await assert.rejects(raw.query(`select public.stage_outlook_exchange_raw_source_snapshot(
    ${literal(f.run)}::uuid,${p.fence.sequence},null,${literal(p.fingerprint)});`), fence)
  await assert.rejects(projection.query(`select public.stage_outlook_exchange_projection_snapshot(
    ${literal(p.fingerprint)},'not even JSON','{}',${json({...p.summary,executionMode:"full"})},'test');`), fence)
  assert.deepEqual(await f.completeState(), before)
}))

test("an old reconcile instruction cannot rebuild templates using a previous certificate during incremental delivery", async () => fixture(async f => {
  await f.changed()
  await apply(f,repair)
  const old = f.baselineProof.result
  const before = await f.completeState()
  await assert.rejects(f.reconcile(old.runId,old.sourceFingerprint),fence)
  const legacy = await f.session("legacy-full-rebuild",false)
  await assert.rejects(legacy.query(`select public.reconcile_outlook_templates_with_certification(${literal(old.runId)}::uuid,${literal(old.sourceFingerprint)});`),fence)
  assert.deepEqual(await f.completeState(),before)
}))

test("the designated full run still certifies the actual changed address and replays only the immutable receipt", async () => fixture(async f => {
  await f.changed()
  await apply(f, repair)
  await f.release()
  const run = randomUUID()
  // Exercise the real admission RPC in an isolated, explicitly simulated
  // open window. The production clock predicate is tested unchanged below.
  await f.owner.query("create or replace function private.outlook_full_start_in_window(p_at timestamptz) returns boolean language sql stable strict set search_path='' as $$ select true $$;")
  assert.equal(await f.acquire(run, "full"), true)
  assert.equal(await f.acquire(run, "incremental"), false, "a live run must not silently switch modes")
  await f.owner.query("create or replace function private.outlook_full_start_in_window(p_at timestamptz) returns boolean language sql stable strict set search_path='' as $$ select false $$;")
  const lock = () => f.owner.one("select to_jsonb(l) from public.outlook_exchange_sync_lock l where lock_name='addressbook';")
  const original = await lock()
  assert.equal(await f.acquire(run, "full"), true, "an already-admitted full run can acknowledge a lost response")
  assert.deepEqual(await lock(), original, "off-hours admission replay must not create or prolong work")
  assert.equal(await f.worker.one(`select to_jsonb(public.renew_outlook_exchange_sync_lock(${literal(run)}::uuid,30));`),true)
  const p = await f.packet(run, "full")
  const result = await f.commitProof(p, {atomicFull:true})
  assert.equal(result.certified, true)
  assert.equal(result.templateReconciliation.reconciled, true)
  const chosen = await f.owner.one("select recipient_resolution#>'{refs,to,0}' from public.email_templates where id='template';")
  assert.equal(chosen.resolvedAddress,"changed@example.invalid")
  await f.release(run)
  const after = await f.completeState()
  assert.equal((await f.commitProof(p, {atomicFull:true})).idempotent, true)
  assert.deepEqual(await f.completeState(), after)
}))

test("only a new full lease is time-gated; Hong Kong boundaries are independent of client time zone", async () => fixture(async f => {
  await apply(f, repair)
  for (const zone of ["UTC", "America/New_York", "Asia/Hong_Kong"]) {
    await f.owner.query("set time zone " + literal(zone) + ";")
    const allowed = await f.owner.one(`select jsonb_agg(private.outlook_full_start_in_window(t) order by t)
      from unnest(array['2026-11-30T05:59:59.999+08','2026-11-30T06:00:00+08','2026-11-30T06:10:00+08',
      '2026-11-30T07:59:59.999+08','2026-11-30T08:00:00+08','2026-11-30T18:43:00+08']::timestamptz[]) t;`)
    assert.deepEqual(allowed,[false,true,true,true,false,false])
  }
  assert.equal(await f.owner.one("select to_jsonb(has_function_privilege('service_role','private.outlook_full_start_in_window(timestamptz)','execute'));"),false)
  await f.owner.query("create or replace function private.outlook_full_start_in_window(p_at timestamptz) returns boolean language sql stable strict set search_path='' as $$ select false $$;")
  await assert.rejects(f.acquire(randomUUID(),"full",await f.session("off-hours-full")),/OUTLOOK_FULL_OUTSIDE_WINDOW/)
  assert.equal(await f.acquire(),true)
  const before = await f.proofState()
  assert.equal((await f.refresh()).mode, "none")
  assert.deepEqual(await f.proofState(),before)
}))

test("a deletion is propagated by identity, and pending or verified delivery never promotes the incremental run", async () => fixture(async f => {
  await apply(f, repair)
  await f.owner.query("delete from public.shared_addressbook_contacts where id='one';")
  const recipients = await f.owner.one("select jsonb_build_array(to_recipients,recipient_resolution#>'{refs,to}') from public.email_templates where id='template';")
  assert.deepEqual(recipients,["",[]])
  assert.equal(await f.acquire(),true)
  const pending = await f.refresh()
  assert.equal(pending.queueSettled,false)
  assert.equal(pending.mode,"none")
  assert.ok(pending.reasons.includes("queue-not-settled"))
  await f.settle()
  const delivered = await f.refresh()
  assert.equal(delivered.queueSettled,true)
  assert.equal(delivered.mode,"none")
  assert.equal(delivered.certificationRunId,f.baselineProof.result.runId)
  assert.equal(await f.owner.one("select to_jsonb(count(*)) from public.outlook_exchange_sync_certifications;"),1)
}))
