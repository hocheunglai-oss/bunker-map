import type { OfficeCalendarEvent } from "@/data/eventCalendar"
import { isValidCalendarDate } from "@/lib/eventCalendarDates"
import { isPlattsEvent, PLATTS_EVENT_TITLE, PLATTS_HOLIDAY_SCHEDULE, type PlattsScheduleDate } from "@/lib/eventCalendarPlatts"

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const publishingClose = /\basia-pacific\/arab gulf oil assessments and market on close process will be basis (\d{1,2})[:.](\d{2})\s*(am|pm) singapore time\b/i

export function parsePlattsScheduleRows(rows: readonly unknown[][]): PlattsScheduleDate[] {
  const header = (rows[0] ?? []).map((value) => String(value ?? "").trim().toLowerCase())
  const yearColumn = header.indexOf("year")
  const dateColumn = header.indexOf("date")
  const commodityColumn = header.indexOf("commodity")
  const servicesColumn = header.indexOf("comments (services)")
  if ([yearColumn, dateColumn, commodityColumn, servicesColumn].includes(-1)) {
    throw new Error("Choose a Pricing Holiday Schedule workbook downloaded from S&P.")
  }

  const results = new Map<string, PlattsScheduleDate>()
  for (const row of rows.slice(1)) {
    if (String(row[commodityColumn] ?? "").trim().toLowerCase() !== "oil") continue
    const match = String(row[servicesColumn] ?? "").replace(/\s+/g, " ").match(publishingClose)
    if (!match) continue
    const hour = Number(match[1])
    const minute = Number(match[2])
    if (hour < 1 || hour > 12 || minute > 59) throw new Error("The schedule contains an invalid Singapore close time.")
    const localHour = hour % 12 + (match[3].toLowerCase() === "pm" ? 12 : 0)
    const time = `${String(localHour).padStart(2, "0")}:${match[2]}`
    if (time >= "16:30") continue

    const dateMatch = String(row[dateColumn] ?? "").trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/)
    const month = dateMatch ? months.findIndex((value) => value.toLowerCase() === dateMatch[2].toLowerCase()) + 1 : 0
    const date = dateMatch && month ? `${dateMatch[3]}-${String(month).padStart(2, "0")}-${dateMatch[1].padStart(2, "0")}` : ""
    if (!isValidCalendarDate(date) || Number(row[yearColumn]) !== Number(date.slice(0, 4))) {
      throw new Error("The schedule contains an invalid date for a Singapore oil entry.")
    }
    const previous = results.get(date)
    if (previous && previous.time !== time) throw new Error(`The schedule has different Singapore close times for ${date}.`)
    results.set(date, { date, time, sourceUrl: PLATTS_HOLIDAY_SCHEDULE })
  }
  if (!results.size) throw new Error("No early Singapore Asia Oil dates were found in this workbook.")
  return [...results.values()].sort((left, right) => left.date.localeCompare(right.date))
}

export async function readPlattsScheduleWorkbook(file: File) {
  if (!file.name.toLowerCase().endsWith(".xlsx") || file.size > 2_000_000) {
    throw new Error("Choose an S&P .xlsx schedule smaller than 2 MB.")
  }
  const xlsx = await import("xlsx")
  const workbook = xlsx.read(await file.arrayBuffer(), { type: "array", sheetRows: 2001 })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error("The workbook has no schedule sheet.")
  const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false })
  if (rows.length >= 2001) throw new Error("Choose one annual S&P schedule workbook at a time.")
  return parsePlattsScheduleRows(rows)
}

export function planPlattsSchedule(
  dates: readonly PlattsScheduleDate[],
  events: readonly OfficeCalendarEvent[],
  deletedIds: readonly string[],
) {
  const existingDates = new Set(events.filter(isPlattsEvent).map((event) => event.startDate))
  const reservedIds = new Set([...deletedIds, ...events.map((event) => event.id)])
  const additions = dates.flatMap(({ date, time, sourceUrl }) => {
    const id = `platts-early-${date}`
    if (existingDates.has(date) || reservedIds.has(id)) return []
    return [{
      id, startDate: date, endDate: date, title: PLATTS_EVENT_TITLE,
      people: [], uncertainPeople: [], tags: [], eventType: "Unclassified" as const, plattsClose: { time, sourceUrl },
    }]
  })
  return { additions, existingCount: dates.filter(({ date }) => existingDates.has(date)).length }
}
