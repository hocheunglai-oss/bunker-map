import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { validateCalendarEmailList } from "@/lib/calendarRecipients"
import { getPlattsClose, isPlattsClose, isPlattsEvent } from "@/lib/eventCalendarPlatts"
import { isCalendarHoliday, type EventCalendarOperation } from "@/lib/eventCalendarProtocol"

export type CalendarMutation = {
  operation: EventCalendarOperation
  events?: unknown[]
  eventIds?: string[]
  expectedEventVersions?: Record<string, unknown>
  expectedAbsentEventIds?: unknown
  expectedSettingVersions?: Record<string, unknown>
  settings?: Record<string, unknown>
  confirmEmailRecipientsClear?: boolean
}

export const EVENT_CALENDAR_MAX_MUTATION_EVENTS = 500
export const EVENT_CALENDAR_MAX_BATCH_MUTATIONS = 10
const MAX_EVENT_ID_LENGTH = 200
const MAX_EVENT_TITLE_LENGTH = 5000
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const EVENT_VERSION_PATTERN = /^[0-9a-f]{64}$/
const EVENT_TYPES = new Set([
  "Public Holiday",
  "Leave or Travel",
  "Meeting",
  "Meeting Room",
  "Unclassified",
])

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.map((item) => String(item || "").trim()).filter(Boolean)))
}

function recordId(value: unknown) {
  return String(asRecord(value).id || "").trim()
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!value || typeof value !== "object") return value

  const record = value as Record<string, unknown>
  return Object.keys(record)
    .sort()
    .reduce<Record<string, unknown>>((result, key) => {
      result[key] = canonicalValue(record[key])
      return result
    }, {})
}

function canonicalJson(value: unknown) {
  return JSON.stringify(canonicalValue(value)) ?? "null"
}

export function getEventCalendarRecordVersion(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

export function getEventCalendarEventVersions(value: unknown) {
  const payload = asRecord(value)
  const versions: Record<string, string> = {}

  for (const event of Array.isArray(payload.events) ? payload.events : []) {
    const id = recordId(event)
    if (id) versions[id] = getEventCalendarRecordVersion(event)
  }

  return versions
}

export function getEventCalendarStoreVersion(value: unknown) {
  return getEventCalendarRecordVersion(asRecord(value))
}

function settingValue(payload: Record<string, unknown>, key: "people" | "emailRecipientsText") {
  if (key === "people") return Array.isArray(payload.people) ? payload.people : []
  return typeof payload.emailRecipientsText === "string" ? payload.emailRecipientsText : ""
}

export function getEventCalendarSettingVersions(value: unknown) {
  const payload = asRecord(value)
  return {
    people: getEventCalendarRecordVersion(settingValue(payload, "people")),
    // Missing uses the fallback; an explicit empty string disables updates.
    // Keep every existing string version stable while distinguishing those modes.
    emailRecipientsText: getEventCalendarRecordVersion(typeof payload.emailRecipientsText === "string" ? payload.emailRecipientsText : null),
  }
}

export class EventCalendarConflictError extends Error {
  readonly code = "EVENT_CALENDAR_CONFLICT"
  readonly payload: Record<string, unknown>
  readonly eventVersions: Record<string, string>
  readonly settingVersions: Record<string, string>
  readonly storeVersion: string

  constructor(message: string, currentValue: unknown) {
    super(message)
    this.name = "EventCalendarConflictError"
    this.payload = asRecord(currentValue)
    this.eventVersions = getEventCalendarEventVersions(currentValue)
    this.settingVersions = getEventCalendarSettingVersions(currentValue)
    this.storeVersion = getEventCalendarStoreVersion(currentValue)
  }
}

export class EventCalendarValidationError extends Error {
  readonly code = "EVENT_CALENDAR_INVALID_MUTATION"

  constructor(message: string) {
    super(message)
    this.name = "EventCalendarValidationError"
  }
}

function conflict(currentValue: unknown, message = "This event changed after this tab loaded. Nothing was saved. The calendar has been refreshed; reopen the event and try again."): never {
  throw new EventCalendarConflictError(message, currentValue)
}

function validDate(value: unknown) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validateStringArray(value: unknown, field: string, index: number) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new EventCalendarValidationError(`Event ${index + 1} has an invalid ${field} list.`)
  }
}

function validatedIncomingEvents(value: unknown) {
  if (!Array.isArray(value)) return []
  if (value.length > EVENT_CALENDAR_MAX_MUTATION_EVENTS) {
    throw new EventCalendarValidationError(`A single calendar change cannot contain more than ${EVENT_CALENDAR_MAX_MUTATION_EVENTS} events.`)
  }

  const ids = new Set<string>()
  return value.map((event, index) => {
    const record = asRecord(event)
    const id = typeof record.id === "string" ? record.id.trim() : ""
    if (!id || record.id !== id || id.length > MAX_EVENT_ID_LENGTH) {
      throw new EventCalendarValidationError(`Event ${index + 1} has an invalid ID.`)
    }
    if (ids.has(id)) {
      throw new EventCalendarValidationError(`The calendar change contains the duplicate event ID ${id}.`)
    }
    ids.add(id)

    if (!validDate(record.startDate) || !validDate(record.endDate)) {
      throw new EventCalendarValidationError(`Event ${index + 1} has an invalid date.`)
    }
    if (String(record.endDate) < String(record.startDate)) {
      throw new EventCalendarValidationError(`Event ${index + 1} ends before it starts.`)
    }
    if (
      typeof record.title !== "string" ||
      !record.title.trim() ||
      record.title.length > MAX_EVENT_TITLE_LENGTH
    ) {
      throw new EventCalendarValidationError(`Event ${index + 1} has an invalid title.`)
    }
    validateStringArray(record.people, "people", index)
    validateStringArray(record.tags, "tags", index)
    if (record.uncertainPeople !== undefined) {
      validateStringArray(record.uncertainPeople, "uncertain people", index)
    }
    if (record.eventType !== undefined && (typeof record.eventType !== "string" || !EVENT_TYPES.has(record.eventType))) {
      throw new EventCalendarValidationError(`Event ${index + 1} has an invalid event type.`)
    }
    if (Object.hasOwn(record, "plattsClose") && (!isPlattsEvent(record) || !isPlattsClose(record.plattsClose))) {
      throw new EventCalendarValidationError(`Event ${index + 1} has invalid Platts closing details.`)
    }
    if (Object.hasOwn(record, "cancelled") && (record.cancelled !== true || isCalendarHoliday(record))) {
      throw new EventCalendarValidationError(`Event ${index + 1} has an invalid cancellation status.`)
    }
    return event
  })
}

/** The recovery reader uses the exact mutation rules before offering a row. */
export function validateEventCalendarEvent(value: unknown) {
  return validatedIncomingEvents([value])[0]
}

function expectedEventVersions(value: unknown) {
  const versions: Record<string, string> = {}
  for (const [id, version] of Object.entries(asRecord(value))) {
    const normalizedId = id.trim()
    const normalizedVersion = typeof version === "string" ? version.trim().toLowerCase() : ""
    if (normalizedId && EVENT_VERSION_PATTERN.test(normalizedVersion)) {
      versions[normalizedId] = normalizedVersion
    }
  }
  return versions
}

function expectedSettingVersions(value: unknown) {
  const versions: Record<string, string> = {}
  for (const [key, version] of Object.entries(asRecord(value))) {
    const normalizedVersion = typeof version === "string" ? version.trim().toLowerCase() : ""
    if (["people", "emailRecipientsText"].includes(key) && EVENT_VERSION_PATTERN.test(normalizedVersion)) {
      versions[key] = normalizedVersion
    }
  }
  return versions
}

function expectedAbsentEventIds(mutation: CalendarMutation, requestedEventIds: string[]) {
  const value = mutation.expectedAbsentEventIds
  const absentIds = new Set<string>()
  if (value === undefined) return absentIds
  if (mutation.operation !== "delete" || !Array.isArray(value) || value.length > EVENT_CALENDAR_MAX_MUTATION_EVENTS) {
    throw new EventCalendarValidationError("Missing-event preconditions are only valid for a bounded Event Calendar deletion.")
  }
  const requestedIds = new Set(requestedEventIds)
  const suppliedVersionIds = new Set(Object.keys(asRecord(mutation.expectedEventVersions)).map((id) => id.trim()))
  for (const id of value) {
    if (typeof id !== "string" || !id || id !== id.trim() || id.length > MAX_EVENT_ID_LENGTH || absentIds.has(id) || !requestedIds.has(id)) {
      throw new EventCalendarValidationError("The missing-event deletion precondition is invalid.")
    }
    // Normalize raw keys just like expectedEventVersions, without filtering
    // values: an empty or malformed version still contradicts "absent".
    if (suppliedVersionIds.has(id)) {
      throw new EventCalendarValidationError("An event cannot have both an existing-version and missing-event deletion precondition.")
    }
    absentIds.add(id)
  }
  return absentIds
}

function safeMutationSettings(mutation: CalendarMutation) {
  const source = asRecord(mutation.settings)
  const allowedKeys = mutation.operation === "settings"
    ? new Set(["people", "emailRecipientsText", "deletedRequiredSeedIds"])
    : mutation.operation === "insert"
      ? new Set(["people"])
    : mutation.operation === "people"
      ? new Set(["people"])
      : mutation.operation === "delete"
        ? new Set(["deletedRequiredSeedIds"])
        : new Set<string>()
  const unknownKeys = Object.keys(source).filter((key) => !allowedKeys.has(key))
  if (unknownKeys.length) {
    throw new EventCalendarValidationError(`Event Calendar settings cannot change ${unknownKeys.join(", ")}.`)
  }

  const settings: Record<string, unknown> = {}
  if (Object.hasOwn(source, "people")) {
    if (!Array.isArray(source.people) || source.people.some((item) => typeof item !== "string")) {
      throw new EventCalendarValidationError("The Event Calendar people list is invalid.")
    }
    settings.people = stringList(source.people)
  }
  if (Object.hasOwn(source, "emailRecipientsText")) {
    if (typeof source.emailRecipientsText !== "string" || source.emailRecipientsText.length > 20000) {
      throw new EventCalendarValidationError("The Event Calendar email recipient list is invalid.")
    }
    try { validateCalendarEmailList(source.emailRecipientsText) } catch (error) {
      throw new EventCalendarValidationError(error instanceof Error ? error.message : "The calendar email list is invalid.")
    }
    settings.emailRecipientsText = source.emailRecipientsText
  }
  if (Object.hasOwn(source, "deletedRequiredSeedIds")) {
    if (!Array.isArray(source.deletedRequiredSeedIds)) {
      throw new EventCalendarValidationError("The required-event deletion list is invalid.")
    }
    settings.deletedRequiredSeedIds = stringList(source.deletedRequiredSeedIds)
  }
  if (mutation.operation === "people" && !Object.hasOwn(settings, "people")) {
    throw new EventCalendarValidationError("The Event Calendar people list is required.")
  }
  return settings
}

function recordsEqual(left: unknown, right: unknown) {
  return canonicalJson(left) === canonicalJson(right)
}

function checkPlattsDate(incoming: unknown, events: unknown[], current: unknown) {
  const candidate = asRecord(incoming)
  if (!isPlattsEvent(candidate) || candidate.cancelled === true) return
  const candidateClose = getPlattsClose(candidate)
  if (events.some((value) => {
    const saved = asRecord(value)
    return saved.id !== candidate.id && saved.startDate === candidate.startDate && saved.cancelled !== true &&
      isPlattsEvent(saved) && (candidateClose || getPlattsClose(saved))
  })) {
    conflict(current, `A Platts entry already exists for ${candidate.startDate}. Review that date and try again.`)
  }
}

export function applyEventCalendarMutation(
  currentValue: unknown,
  mutation: CalendarMutation,
) {
  const current = asRecord(currentValue)
  const incomingEvents = validatedIncomingEvents(mutation.events)
  const requestedEventIds = stringList(mutation.eventIds)
  const expectedAbsentIds = expectedAbsentEventIds(mutation, requestedEventIds)
  const expectedVersions = expectedEventVersions(mutation.expectedEventVersions)
  const expectedSettings = expectedSettingVersions(mutation.expectedSettingVersions)
  const settings = safeMutationSettings(mutation)
  const deletedIds = new Set(stringList(current.deletedEventIds))
  // A legacy required-seed marker is deletion intent too. Use it only for
  // eligibility; do not copy unrelated markers into general tombstones.
  const blockedIds = new Set([...deletedIds, ...stringList(current.deletedRequiredSeedIds)])
  let events = Array.isArray(current.events) ? [...current.events] : []

  const rebuildEventIndex = () => new Map(
    events
      .map((event, index) => [recordId(event), { event, index }] as const)
      .filter(([id]) => Boolean(id)),
  )

  if (["create", "update", "upsert"].includes(mutation.operation) && !incomingEvents.length) {
    throw new EventCalendarValidationError("At least one valid event is required for this calendar change.")
  }
  if (mutation.operation === "insert" && !incomingEvents.length && !Object.hasOwn(settings, "people")) {
    throw new EventCalendarValidationError("At least one valid event is required for this calendar change.")
  }
  if (mutation.operation !== "insert" && incomingEvents.some((event) => asRecord(event).cancelled === true)) {
    throw new EventCalendarValidationError("Use Cancel Event to mark a saved event as cancelled.")
  }

  if (mutation.operation === "cancel") {
    if (requestedEventIds.length !== 1 || incomingEvents.length) {
      throw new EventCalendarValidationError("Select one saved event to cancel.")
    }
    const [id] = requestedEventIds
    const existing = rebuildEventIndex().get(id)
    if (!existing || blockedIds.has(id) || expectedVersions[id] !== getEventCalendarRecordVersion(existing.event)) {
      conflict(current, "This event changed or was removed. Reopen the latest version before cancelling.")
    }
    const event = asRecord(existing.event)
    if (isCalendarHoliday(event)) {
      throw new EventCalendarValidationError("Public holidays cannot be cancelled here. Manage them in Calendar Settings.")
    }
    if (event.cancelled === true) conflict(current, "This event is already cancelled.")
    events[existing.index] = { ...event, cancelled: true }
  } else if (mutation.operation === "create" || mutation.operation === "update" || mutation.operation === "upsert") {
    const eventIndex = rebuildEventIndex()

    for (const incomingEvent of incomingEvents) {
      const id = recordId(incomingEvent)
      const existing = eventIndex.get(id)
      checkPlattsDate(incomingEvent, events, current)

      if (mutation.operation === "create") {
        if (blockedIds.has(id)) {
          conflict(current, "This event ID was previously deleted. Nothing was overwritten; reopen the calendar and create the event again.")
        }
        if (existing) {
          if (recordsEqual(existing.event, incomingEvent)) continue
          conflict(current, "Another event already uses this ID. Nothing was overwritten; reopen the calendar and create the event again.")
        }
        events.push(incomingEvent)
        eventIndex.set(id, { event: incomingEvent, index: events.length - 1 })
        continue
      }

      if (!existing) {
        if (mutation.operation === "upsert" && !expectedVersions[id] && !blockedIds.has(id)) {
          events.push(incomingEvent)
          eventIndex.set(id, { event: incomingEvent, index: events.length - 1 })
          continue
        }
        conflict(current, "This event was deleted or is no longer available. Nothing was saved; refresh the calendar before continuing.")
      }

      if (recordsEqual(existing.event, incomingEvent)) continue
      if (asRecord(existing.event).cancelled === true) conflict(current, "This event is cancelled and cannot be edited.")
      if (!expectedVersions[id] || expectedVersions[id] !== getEventCalendarRecordVersion(existing.event)) {
        conflict(current)
      }

      events[existing.index] = incomingEvent
      eventIndex.set(id, { event: incomingEvent, index: existing.index })
    }
  } else if (mutation.operation === "insert") {
    const eventIndex = rebuildEventIndex()
    for (const incomingEvent of incomingEvents) {
      const id = recordId(incomingEvent)
      if (eventIndex.has(id) || blockedIds.has(id)) continue
      checkPlattsDate(incomingEvent, events, current)
      events.push(incomingEvent)
      eventIndex.set(id, { event: incomingEvent, index: events.length - 1 })
    }
  } else if (mutation.operation === "delete") {
    if (!requestedEventIds.length) {
      throw new EventCalendarValidationError("At least one event ID is required for deletion.")
    }
    const eventIndex = rebuildEventIndex()
    for (const id of requestedEventIds) {
      const existing = eventIndex.get(id)
      if (!existing) {
        if (deletedIds.has(id) || expectedAbsentIds.has(id)) continue
        conflict(current, "This event is no longer available. Nothing else was changed; refresh the calendar before continuing.")
      }
      if (expectedAbsentIds.has(id)) {
        conflict(current, "This event was saved by another tab. Nothing was deleted; reopen it to review the current event first.")
      }
      if (!expectedVersions[id] || expectedVersions[id] !== getEventCalendarRecordVersion(existing.event)) {
        conflict(current)
      }
    }

    const deletionSet = new Set(requestedEventIds)
    events = events.filter((event) => !deletionSet.has(recordId(event)))
    for (const id of requestedEventIds) deletedIds.add(id)
  }

  const nextSettings: Record<string, unknown> = {}
  if (Object.hasOwn(settings, "people")) {
    const currentPeople = stringList(current.people)
    const requestedPeople = stringList(settings.people)
    if (mutation.operation === "insert") {
      nextSettings.people = Array.from(new Set([...currentPeople, ...requestedPeople]))
    } else {
      if (
        !recordsEqual(currentPeople, requestedPeople) &&
        expectedSettings.people !== getEventCalendarRecordVersion(settingValue(current, "people"))
      ) {
        conflict(current, "The People list changed after this window opened. Nothing was overwritten; reopen People Columns and try again.")
      }
      nextSettings.people = requestedPeople
    }
  }
  if (Object.hasOwn(settings, "emailRecipientsText")) {
    const emailListChanged = !recordsEqual(current.emailRecipientsText, settings.emailRecipientsText)
    if (
      emailListChanged &&
      expectedSettings.emailRecipientsText !== getEventCalendarSettingVersions(current).emailRecipientsText
    ) {
      conflict(current, "The email reminder list changed after this window opened. Nothing was overwritten; reopen Email Reminders and try again.")
    }
    if (
      emailListChanged &&
      validateCalendarEmailList(settings.emailRecipientsText).length === 0 &&
      mutation.confirmEmailRecipientsClear !== true
    ) {
      throw new EventCalendarValidationError("Confirm that you want to clear the email list and disable event-update emails. Daily reminders are not affected. Nothing was saved.")
    }
    nextSettings.emailRecipientsText = settings.emailRecipientsText
  }
  if (Object.hasOwn(settings, "deletedRequiredSeedIds")) {
    nextSettings.deletedRequiredSeedIds = Array.from(new Set([
      ...stringList(current.deletedRequiredSeedIds),
      ...stringList(settings.deletedRequiredSeedIds),
    ]))
  }

  return {
    ...current,
    ...nextSettings,
    events,
    deletedEventIds: Array.from(deletedIds),
  }
}

export async function mutateEventCalendarStore(
  supabase: SupabaseClient,
  mutation: CalendarMutation,
) {
  return mutateEventCalendarStoreBatch(supabase, [mutation])
}

// Trusted server callers can commit a previewed holiday correction as one
// change. Individual records/settings still undergo their normal validation.
export async function mutateEventCalendarStoreBatch(
  supabase: SupabaseClient,
  mutations: CalendarMutation[],
  expectedStoreVersion?: string,
) {
  if (!mutations.length || mutations.length > EVENT_CALENDAR_MAX_BATCH_MUTATIONS) throw new EventCalendarValidationError("Invalid calendar batch.")
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const { data: current, error: readError } = await supabase
      .from("office_calendar_store")
      .select("payload, updated_at")
      .eq("key", "event-calendar")
      .maybeSingle()
    if (readError) throw readError

    if (expectedStoreVersion && getEventCalendarStoreVersion(current?.payload) !== expectedStoreVersion) {
      conflict(current?.payload, "The calendar changed since this preview. Refresh the preview before applying holiday corrections.")
    }
    const nextPayload = mutations.reduce((payload, mutation) => applyEventCalendarMutation(payload, mutation), current?.payload)
    if (current && canonicalJson(nextPayload) === canonicalJson(current.payload)) {
      return current.payload
    }

    const currentUpdatedAt = current?.updated_at
      ? new Date(current.updated_at).getTime()
      : 0
    const nextUpdatedAt = new Date(Math.max(Date.now(), currentUpdatedAt + 1)).toISOString()

    if (!current) {
      const { data: inserted, error: insertError } = await supabase
        .from("office_calendar_store")
        .insert({ key: "event-calendar", payload: nextPayload, updated_at: nextUpdatedAt })
        .select("payload")
        .maybeSingle()
      if (!insertError && inserted) return inserted.payload
      if (insertError?.code !== "23505") throw insertError
      continue
    }

    const { data: updated, error: updateError } = await supabase
      .from("office_calendar_store")
      .update({ payload: nextPayload, updated_at: nextUpdatedAt })
      .eq("key", "event-calendar")
      .eq("updated_at", current.updated_at)
      .select("payload")
      .maybeSingle()
    if (updateError) throw updateError
    if (updated) return updated.payload
  }

  throw new Error("Event Calendar changed repeatedly while saving. Nothing was changed by this request; please retry.")
}
