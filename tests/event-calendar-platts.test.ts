import assert from "node:assert/strict"
import test from "node:test"
import type { OfficeCalendarEvent } from "../data/eventCalendar"
import { getPlattsClose, PLATTS_EVENT_TITLE, PLATTS_HOLIDAY_SCHEDULE } from "../lib/eventCalendarPlatts"
import { validateEventCalendarPayload } from "../lib/eventCalendarResponse"
import {
  applyEventCalendarMutation,
  EventCalendarConflictError,
  EventCalendarValidationError,
  getEventCalendarEventVersions,
} from "../lib/eventCalendarStore"

const close = { time: "12:30", sourceUrl: PLATTS_HOLIDAY_SCHEDULE }
const event = (id: string, date: string): OfficeCalendarEvent => ({
  id, startDate: date, endDate: date, title: PLATTS_EVENT_TITLE, people: [], tags: [],
})

test("only the two published December dates get the legacy time, and cancelled dates do not show it", () => {
  for (const date of ["2026-12-24", "2026-12-31"]) {
    const saved = event(date, date)
    const verified = getPlattsClose(saved)
    assert.equal(verified?.time, "12:30")
    assert.match(verified?.sourceUrl ?? "", /112726-christmas-new-years-day-publishing-schedules-for-platts-asia-oil$/)
    assert.equal(getPlattsClose({ ...saved, cancelled: true }), undefined)
    assert.equal(getPlattsClose({ ...saved, title: "OFFICE HOLIDAY" }), undefined)
    assert.equal(getPlattsClose({ ...saved, endDate: "2027-01-01" }), undefined)
  }
  assert.equal(getPlattsClose(event("unverified", "2027-12-24")), undefined)
})

test("a versioned batch corrects a current row and adds a new date, rejecting conflicting writes", () => {
  const current = { events: [event("existing", "2026-12-24")] }
  const corrected = { ...current.events[0], plattsClose: { ...close, time: "12:45" } }
  const added = { ...event("new", "2027-12-24"), plattsClose: close }
  const change = { operation: "upsert" as const, events: [corrected, added], expectedEventVersions: getEventCalendarEventVersions(current) }
  const saved = applyEventCalendarMutation(current, change)
  assert.deepEqual(saved.events, [corrected, added])
  assert.equal(getPlattsClose(corrected)?.time, "12:45")
  assert.deepEqual(applyEventCalendarMutation(saved, change), saved)
  assert.throws(() => applyEventCalendarMutation(saved, { operation: "upsert", events: [{ ...added, id: "new-in-another-tab" }] }), EventCalendarConflictError)
  const unverifiedDuplicate = event("generic-editor", added.startDate)
  assert.throws(() => applyEventCalendarMutation(saved, { operation: "create", events: [unverifiedDuplicate] }), EventCalendarConflictError)
  assert.throws(() => applyEventCalendarMutation(saved, { ...change, events: [{ ...corrected, plattsClose: close }] }), EventCalendarConflictError)
})

test("the calendar does not save or render malformed closing details", () => {
  const valid = { ...event("market-hours", "2027-12-24"), plattsClose: close }
  assert.deepEqual(validateEventCalendarPayload({ events: [valid] }), { events: [valid] })
  for (const invalid of [
    { ...valid, title: "ANOTHER EVENT" },
    { ...valid, endDate: "2027-12-25" },
    { ...valid, plattsClose: { ...close, time: "24:00" } },
    { ...valid, plattsClose: { ...close, sourceUrl: PLATTS_HOLIDAY_SCHEDULE.replace("spglobal.com", "spglobal.com.example.test") } },
    { ...valid, plattsClose: { ...close, sourceUrl: PLATTS_HOLIDAY_SCHEDULE.replace("https://", "https://example.test@") } },
  ]) {
    assert.throws(() => validateEventCalendarPayload({ events: [invalid] }))
    assert.throws(() => applyEventCalendarMutation({ events: [] }, { operation: "create", events: [invalid] }), EventCalendarValidationError)
  }
})
