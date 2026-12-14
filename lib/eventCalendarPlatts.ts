import { isValidCalendarDate } from "@/lib/eventCalendarDates"

export const PLATTS_EVENT_TITLE = "PLATTS STARTS AT 12:00"
export const PLATTS_HOLIDAY_SCHEDULE = "https://www.spglobal.com/energy/en/pricing-benchmarks/our-methodology/holiday"

export type PlattsClose = { time: string; sourceUrl: string }
export type PlattsScheduleDate = PlattsClose & { date: string }

type PlattsEventFields = {
  title?: unknown
  startDate?: unknown
  endDate?: unknown
  cancelled?: unknown
  plattsClose?: unknown
}

const subscriberNotes = "https://www.spglobal.com/energy/en/pricing-benchmarks/our-methodology/subscriber-notes"
const yearEnd2026 = "112726-christmas-new-years-day-publishing-schedules-for-platts-asia-oil"
const published2026Notes = {
  "2026-02-16": "011526-lunar-new-year-publishing-schedule-for-platts-asia-oil",
  "2026-04-02": "032326-good-friday-publishing-schedule-for-s-ampp-global-energy-asia-oil",
  "2026-04-30": "041426-labor-day-publishing-schedule-for-asia-oil",
  "2026-05-29": "050426-vesak-day-publishing-schedule-for-asia-oil",
  "2026-08-07": "071326-singapore-national-day-publishing-schedule-for-platts-asia-oil",
  "2026-11-06": "100526-singapore-deepavali-publishing-schedule-for-platts-asia-oil",
  "2026-12-24": yearEnd2026,
  "2026-12-31": yearEnd2026,
}

// Singapore Asia Oil rows in the publisher's 2026 and 2027 workbooks, checked 2026-12-14.
export const PUBLISHED_PLATTS_DATES: readonly PlattsScheduleDate[] = [
  ...Object.entries(published2026Notes).map(([date, slug]) => ({ date, time: "12:30", sourceUrl: `${subscriberNotes}/${slug}` })),
  ...["2027-02-05", "2027-03-25", "2027-05-14", "2027-08-06", "2027-12-24", "2027-12-31"]
    .map((date) => ({ date, time: "12:30", sourceUrl: PLATTS_HOLIDAY_SCHEDULE })),
]

export function isPlattsEvent(event: PlattsEventFields) {
  return event.title === PLATTS_EVENT_TITLE && isValidCalendarDate(event.startDate) && event.startDate === event.endDate
}

export function isPlattsCloseTime(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
}

export function isPlattsSourceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || value.trim() !== value) return false
  try {
    const url = new URL(value)
    return !url.username && !url.password && ["https://www.spglobal.com", "https://spglobal.com"].includes(url.origin) &&
      /^\/energy\/en\/pricing-benchmarks\/our-methodology\/(?:holiday|subscriber-notes\/[a-z\d-]+)\/?$/i.test(url.pathname)
  } catch {
    return false
  }
}

export function isPlattsClose(value: unknown): value is PlattsClose {
  return Boolean(value && typeof value === "object" && "time" in value && "sourceUrl" in value &&
    isPlattsCloseTime(value.time) && isPlattsSourceUrl(value.sourceUrl))
}

export function getPlattsClose(event: PlattsEventFields): PlattsClose | undefined {
  if (event.cancelled || !isPlattsEvent(event)) return
  if (isPlattsClose(event.plattsClose)) return event.plattsClose
  return PUBLISHED_PLATTS_DATES.find(({ date }) => date === event.startDate)
}
