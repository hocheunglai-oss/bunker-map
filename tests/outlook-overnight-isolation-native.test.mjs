import assert from "node:assert/strict"
import test from "node:test"
import { setupAtomicEligibility, source, randomUUID, literal, json } from "./fixtures/outlook-atomic-eligibility-native.mjs"
import { fn } from "./fixtures/outlook-insertion-native.mjs"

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
