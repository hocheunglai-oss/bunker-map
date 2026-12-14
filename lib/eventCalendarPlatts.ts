import { isValidCalendarDate } from "@/lib/eventCalendarDates"

export const PLATTS_EVENT_TITLE = "PLATTS STARTS AT 12:00"
export const PLATTS_HOLIDAY_SCHEDULE = "https://www.spglobal.com/energy/en/pricing-benchmarks/our-methodology/holiday"

export type PlattsClose = { time: string; sourceUrl: string }

type PlattsEventFields = {
  title?: unknown
  startDate?: unknown
  endDate?: unknown
  cancelled?: unknown
  plattsClose?: unknown
}

const december2026Close: PlattsClose = {
  time: "12:30",
  sourceUrl: "https://www.spglobal.com/energy/en/pricing-benchmarks/our-methodology/subscriber-notes/112726-christmas-new-years-day-publishing-schedules-for-platts-asia-oil",
}
const december2026Dates = new Set(["2026-12-24", "2026-12-31"])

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
  // These two dates already have saved rows. The publisher's notice supplies their closing time.
  if (december2026Dates.has(String(event.startDate))) return december2026Close
}
