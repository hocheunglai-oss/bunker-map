import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { buildHealthAlertHtml, deliverHealthAlerts, healthAlertObservation, type HealthAlertStore } from "../lib/systemHealthAlerts"
import type { HealthCheck } from "../lib/systemHealth"
import { evaluateDatabaseBackupProtection, unknownBackupProtection } from "../lib/backupProtectionPolicy"

const check: HealthCheck = {
  id: "drive-file-content-backup", label: "Drive File Content Backup", status: "warning",
  message: "One file is overdue for backup", checkedAt: "2026-09-23T00:30:00.000Z",
  details: { alertLevel: 1, notificationEligible: true, incidentResolved: false },
}
const protectionId = "drive-file-content-protection"

test("daily backup sends once across two missed nights, preserves unknowns, and re-arms only after verified recovery", async () => {
  const time = Date.parse("2026-12-01T08:32:00+08:00"), day = 86_400_000
  const stale = (now: number, receipt = "2026-11-30T03:16:00+08:00") =>
    evaluateDatabaseBackupProtection({ now, receiptCreatedAt: receipt, inventoryCurrent: true })
  let delivered = 0, level = 0, claimed = 0
  const store: HealthAlertStore = {
    async claim([o]) { assert.equal(o.check_id, "backup"); if (o.alert_level === 0) level = 0
      if (o.alert_level !== null && o.alert_level > level) { claimed = o.alert_level; return ["backup"] } return [] },
    async finish(_token, accepted) { assert.ok(accepted); level = claimed },
  }
  const observe = (state: Pick<HealthCheck, "status" | "message" | "details">, now = time) => deliverHealthAlerts({
    checks: [{ ...state, id: "backup", label: "Daily Backup", checkedAt: new Date(now).toISOString() }],
    muted: () => false, token: "fixture", store, send: async () => { delivered++ },
  })
  await observe(stale(time))
  await observe(unknownBackupProtection())
  assert.equal(stale(time + day).status, "error")
  await observe(stale(time + day), time + day)
  assert.equal(delivered, 1, "no second email for the same late backup")
  await observe({ status: "error", message: "Checksum mismatch", details: { alertLevel: 2, notificationEligible: true, incidentResolved: false } })
  assert.equal(delivered, 2, "a new proof failure is actionable")
  await observe(stale(time + day), time + day)
  await observe(stale(time + day, "2026-12-02T03:18:00+08:00"), time + day)
  assert.equal(delivered, 2)
  await observe(stale(time + 2 * day, "2026-12-02T03:18:00+08:00"), time + 2 * day)
  assert.equal(delivered, 3, "a later distinct outage alerts after genuine recovery")
})

test("pending results preserve an incident; confirmed recovery clears it", () => {
  assert.equal(healthAlertObservation({ ...check, status: "ok", details: { incidentResolved: false } }, false).alert_level, null)
  assert.equal(healthAlertObservation({ ...check, status: "ok", details: { incidentResolved: true } }, false).alert_level, 0)
  assert.equal(healthAlertObservation({ ...check, details: { notificationEligible: false } }, false).alert_level, null)
  assert.equal(healthAlertObservation(check, true).alert_level, null)
  assert.equal(healthAlertObservation(check, false).alert_level, 1)
  assert.equal(healthAlertObservation({ ...check, details: { alertLevel: 2 } }, false).alert_level, 2)
  assert.equal(healthAlertObservation({ ...check, status: "error", details: { alertLevel: 1 } }, false).alert_level, 1)
  assert.equal(healthAlertObservation({ ...check, details: { incidentResolved: true, notificationEligible: false, storageAdvice: true } }, false).alert_level, 0)
  assert.equal(healthAlertObservation(check, false).check_id, protectionId)
})

test("no claim means no email and no delivery acknowledgement", async () => {
  const store: HealthAlertStore = { claim: async () => [], finish: async () => assert.fail("no claim") }
  const result = await deliverHealthAlerts({ checks: [check], muted: () => false, token: "test", store, send: async () => assert.fail("duplicate email") })
  assert.deepEqual(result, [])
})

test("only claimed checks are sent, then delivery is acknowledged", async () => {
  const sequence: string[] = []
  const store: HealthAlertStore = {
    claim: async (observations) => {
      assert.equal(observations.length, 2)
      sequence.push("claim")
      return [protectionId]
    },
    finish: async (token, delivered) => {
      assert.equal(token, "test")
      assert.equal(delivered, true)
      sequence.push("acknowledge")
    },
  }
  await deliverHealthAlerts({ checks: [check, { ...check, id: "other" }], muted: () => false, token: "test", store,
    send: async (checks) => { assert.deepEqual(checks, [check]); sequence.push("send") },
  })
  assert.deepEqual(sequence, ["claim", "send", "acknowledge"])
})

test("failed sends release claims without advancing the notified level", async () => {
  const results: boolean[] = []
  await assert.rejects(deliverHealthAlerts({ checks: [check], muted: () => false, token: "test",
    store: { claim: async () => [protectionId], finish: async (_, delivered) => { results.push(delivered) } },
    send: async () => { throw new Error("SMTP unavailable") },
  }), /SMTP unavailable/)
  assert.deepEqual(results, [false])
})

test("failed acknowledgement after send keeps lease rather than inviting immediate duplicates", async () => {
  const results: boolean[] = []
  await assert.rejects(deliverHealthAlerts({ checks: [check], muted: () => false, token: "test",
    store: { claim: async () => [protectionId], finish: async (_, delivered) => { results.push(delivered); throw new Error("DB unavailable") } },
    send: async () => {},
  }), /DB unavailable/)
  assert.deepEqual(results, [true])
})

test("unavailable persistent deduplication never falls back to sending every day", async () => {
  await assert.rejects(deliverHealthAlerts({ checks: [check], muted: () => false, token: "test",
    store: { claim: async () => { throw new Error("DB unavailable") }, finish: async () => {} },
    send: async () => assert.fail("unclaimed email"),
  }), /DB unavailable/)
})

test("email is concise, uses HKT, escapes file names, and omits technical dump", () => {
  const html = buildHealthAlertHtml([{ ...check, details: {
    missingFileNames: '<img src=x onerror="bad()">', lastSuccessfulBackupAt: "2026-09-22T18:05:00Z",
    action: "Check backup job", artifactSha256: "internalhash", ageHours: 25,
  } }], check.checkedAt)
  assert.match(html, /23 Sept 2026, 02:05 HKT/)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img|internalhash|artifactSha256|ageHours|<table/)
  assert.match(html, /https:\/\/fcuno.com\/admin\/systemhealth/)
  const many = buildHealthAlertHtml([{ ...check, details: { missingFiles: 5, missingFileNames: "One; Two; Three; Four; Five" } }], check.checkedAt)
  assert.match(many, /One; Two; Three; and 2 more/)
  assert.doesNotMatch(many, /Four|Five/)
  const longName = "📄".repeat(90) + ".pdf"
  const shortened = buildHealthAlertHtml([{ ...check, details: { missingFiles: 1, missingFileNames: longName } }], check.checkedAt)
  assert.ok(shortened.includes("📄".repeat(77) + "…"))
  assert.ok(!shortened.includes("📄".repeat(78)))
  assert.ok(!shortened.includes("\uFFFD"), "display truncation cannot split a Unicode code point")
})

test("notification state is private, service-only, and not a new business-backup table", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20260924022019_system_health_alert_incidents.sql", import.meta.url), "utf8")
  assert.match(sql, /create table private\.system_health_alert_incidents/)
  assert.match(sql, /enable row level security/)
  assert.match(sql, /security invoker set search_path = ''/)
  assert.match(sql, /revoke all on function public\.claim_system_health_alerts\(jsonb, uuid, text\) from public, anon, authenticated/)
  assert.match(sql, /grant execute on function public\.claim_system_health_alerts\(jsonb, uuid, text\) to service_role/)
  assert.doesNotMatch(sql, /create table public\./)
})
