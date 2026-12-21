import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { AUDIT_BROWSING_INDEX_SELECT, AUDIT_SELECT, mapAuditLog } from "@/lib/auditLog"
import { AuditBrowsingError, compareAuditBrowsePositions, validateAuditBrowsePosition, type AuditBrowsePosition } from "@/lib/auditBrowsingCursor"

export async function readAuditBrowsingBatch(client: SupabaseClient, after: AuditBrowsePosition | null, limit: number, options: { compact?: boolean; actor?: string } = {}) {
  // Exact count is the count of THIS raw keyset statement, not a displayed
  // history total. It proves exhaustion even with a lower provider row cap.
  let query = client.from("audit_logs").select(options.compact ? AUDIT_BROWSING_INDEX_SELECT : AUDIT_SELECT, { count: "exact" })
    .or("table_schema.eq.public,and(table_schema.eq.app,table_name.in.(outlook_template_insertion_attempts,spc_user_management_events,spc_mfa_test_events))")
    .in("actor_source", ["app", "header"])
    .order("occurred_at", { ascending: false }).order("id", { ascending: false }).limit(limit)
  // Only narrow ordinary logins. Include both possible actor fields and
  // surrounding whitespace. Exact equality is still checked in JavaScript.
  // Never interpolate PostgREST operators or user-supplied pattern syntax.
  const actor = options.actor
  if (actor && actor !== "all" && /^(?:spc:)?[a-z0-9@.+_-]{1,120}$/.test(actor)) {
    // Explicit case pairs avoid database locale differences. The Kelvin
    // sign is the other Unicode character that lowercases to ASCII k.
    const pattern = actor.replace(/[a-z.+]/g, c => {
      if (c === "." || c === "+") return `[${c}]`
      return c === "k" ? "[kKK]" : `[${c}${c.toUpperCase()}]`
    })
    query = query.or(`actor_id.match."${pattern}",actor_name.match."${pattern}"`)
  }
  if (after) {
    validateAuditBrowsePosition(after)
    query = query.or(`occurred_at.lt.${after.occurredAt},and(occurred_at.eq.${after.occurredAt},id.lt.${after.id})`)
  }
  const { data, count, error } = await query
  if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count! < data.length || data.length > limit
    || !data.length && count !== 0) throw new AuditBrowsingError(503)
  const records = (data as unknown as Parameters<typeof mapAuditLog>[0][]).map(mapAuditLog)
  let previous = after
  for (const record of records) {
    const position = { occurredAt: record.occurredAt, id: record.id }
    try { validateAuditBrowsePosition(position) } catch { throw new AuditBrowsingError(503) }
    if (previous && compareAuditBrowsePositions(position, previous) >= 0) throw new AuditBrowsingError(503)
    previous = position
  }
  return { records, exhausted: data.length === count }
}

function isDatabaseUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

/** Small non-secret classification map. Never silently accept a provider cap. */
export async function loadAuditBrowsingPortNames(client: SupabaseClient) {
  const ports = new Map<string, string>()
  let after: string | number | null = null
  for (;;) {
    let query = client.from("ports").select("id,name", { count: "exact" }).order("id", { ascending: true }).limit(250)
    if (after !== null) query = query.gt("id", after)
    const { data, count, error } = await query
    if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count! < data.length || data.length > 250
      || !data.length && count !== 0) throw new AuditBrowsingError(503)
    for (const { id, name } of data as Array<{ id: unknown; name: unknown }>) {
      // PostgreSQL emits canonical UUIDs in byte order. Keep numeric keys numeric
      // for older sources and never compare across types, even between batches.
      const validId = isDatabaseUuid(id) || (typeof id === "number" && Number.isSafeInteger(id) && id >= 0)
      if (!validId || typeof name !== "string" || (after !== null && (typeof id !== typeof after || id <= after))) {
        throw new AuditBrowsingError(503)
      }
      ports.set(String(id), name)
      after = id
    }
    if (data.length === count) return ports
  }
}

export async function loadAuditBrowsingUserNames(client: SupabaseClient, table: "admin_users" | "spc_users") {
  const users: Array<{ username: string; displayName: string }> = []
  const normalizedNames = new Map<string, string>()
  let after: string | null = null
  for (;;) {
    let query = client.from(table).select("id,username,display_name", { count: "exact" }).order("id", { ascending: true }).limit(250)
    if (after !== null) query = query.gt("id", after)
    const { data, count, error } = await query
    if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count! < data.length || data.length > 250
      || !data.length && count !== 0) throw new AuditBrowsingError(503)
    for (const user of data as Array<{ id: string; username: string; display_name: string | null }>) {
      if (!isDatabaseUuid(user.id)
        || after !== null && user.id <= after || typeof user.username !== "string"
        || user.display_name !== null && typeof user.display_name !== "string") throw new AuditBrowsingError(503)
      after = user.id
      if (!user.username.trim()) continue
      const displayName = user.display_name?.trim() || user.username
      const normalized = user.username.trim().toLowerCase()
      // Do not choose an arbitrary winner if independently stored user names
      // collapse under the existing JavaScript normalization differently.
      if (normalizedNames.has(normalized) && normalizedNames.get(normalized) !== displayName) throw new AuditBrowsingError(503)
      normalizedNames.set(normalized, displayName)
      users.push({ username: user.username, displayName })
    }
    if (data.length === count) return users
  }
}
