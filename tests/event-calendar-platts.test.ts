import assert from "node:assert/strict"
import test from "node:test"
import type { OfficeCalendarEvent } from "../data/eventCalendar"
import { getPlattsClose, PLATTS_EVENT_TITLE, PLATTS_HOLIDAY_SCHEDULE, PUBLISHED_PLATTS_DATES } from "../lib/eventCalendarPlatts"
import { parsePlattsScheduleRows, planPlattsSchedule } from "../lib/eventCalendarPlattsImport"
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

test("publisher references cover existing rows on the verified dates and exclude cancelled rows", () => {
  for (const date of ["2026-12-24", "2026-12-31"]) {
    const saved = event(date, date)
    const verified = getPlattsClose(saved)
    assert.equal(verified?.time, "12:30")
    assert.match(verified?.sourceUrl ?? "", /112726-christmas-new-years-day-publishing-schedules-for-platts-asia-oil$/)
    assert.equal(getPlattsClose({ ...saved, cancelled: true }), undefined)
    assert.equal(getPlattsClose({ ...saved, title: "OFFICE HOLIDAY" }), undefined)
    assert.equal(getPlattsClose({ ...saved, endDate: "2027-01-01" }), undefined)
  }
  assert.equal(PUBLISHED_PLATTS_DATES.filter(({ date }) => date.startsWith("2026")).length, 8)
  assert.equal(PUBLISHED_PLATTS_DATES.filter(({ date }) => date.startsWith("2027")).length, 6)
  assert.equal(getPlattsClose(event("christmas-2027", "2027-12-24"))?.sourceUrl, PLATTS_HOLIDAY_SCHEDULE)
  assert.equal(getPlattsClose(event("unverified", "2027-12-30")), undefined)
})

test("workbook import reads the Singapore oil service comment and deduplicates dates", () => {
  const header = ["Year", "Date", "Commodity", "Comments (Services)", "Countries/Cities"]
  const service = "Asia-Pacific/Arab Gulf oil assessments and Market on Close process will be basis 12:30 pm Singapore time."
  const applicable = [2027, "05-Feb-2027", "Oil", service, "Canada"]
  const dates = parsePlattsScheduleRows([
    header, applicable, applicable,
    [2027, "08-Feb-2027", "Oil", "No Singapore oil assessments.", "Singapore"],
    [2027, "09-Feb-2027", "LNG", service],
    [2027, "10-Feb-2027", "Oil", service.replace("Singapore", "London")],
    [2027, "11-Feb-2027", "Oil", service.replace("12:30", "4:30")],
  ])
  assert.deepEqual(dates, [{ date: "2027-02-05", ...close }])
  assert.throws(() => parsePlattsScheduleRows([header, [2027, "29-Feb-2027", "Oil", service]]), /invalid date/)
  assert.throws(() => parsePlattsScheduleRows([header, applicable, [2027, "05-Feb-2027", "Oil", service.replace("12:30", "12:45")]]), /different Singapore close times/)
  assert.throws(() => parsePlattsScheduleRows([["Date"], ["05-Feb-2027"]]), /Pricing Holiday Schedule workbook/)
})

test("review proposes only missing days and respects existing and intentionally removed entries", () => {
  const dates = ["2027-02-05", "2027-03-25", "2027-05-14", "2027-08-06"].map((date) => ({ date, ...close }))
  const existing = [event("manual", "2027-02-05"), { ...event("cancelled", "2027-03-25"), cancelled: true as const }]
  const plan = planPlattsSchedule(dates, existing, ["platts-early-2027-05-14"])
  assert.equal(plan.existingCount, 2)
  assert.deepEqual(plan.additions.map(({ id, startDate }) => [id, startDate]), [["platts-early-2027-08-06", "2027-08-06"]])
  assert.equal(planPlattsSchedule(dates, [...existing, ...plan.additions], ["platts-early-2027-05-14"]).additions.length, 0)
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
