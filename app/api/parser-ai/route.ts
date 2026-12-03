import { NextResponse } from "next/server"
import { requireAdminPagePermission } from "@/lib/adminAuth"
import {
  applyVlsfoMaxRemarksToShortenedEnquiry,
  buildShortenedEnquiry,
  detectVlsfoMaxRemarks,
  findEnquiryDates,
  normalizeEnquiryQuantityText,
  type VlsfoMaxRemark,
} from "@/lib/enquiryShortener"
import {
  extractEnquiryPort,
  isValidImo,
  parseEnquiryWorksheetGuess,
} from "@/lib/enquiryWorksheetParser"
import {
  buildSpcStandardEnquiry,
  cleanSpcEnquiryText,
  ensureSpcSingaporeEta,
  extractExplicitSpcFuelFields,
  parseSpcEnquiryText,
} from "@/lib/spcEnquiryText"
import { requireSpcPagePermission } from "@/lib/spcAuth"
import { recordOpenAiUsage } from "@/lib/openAiUsage"
import { DEFAULT_PARSER_AI_MODEL } from "@/lib/parserAiConfig"
import { normalizeIndexedEnquiryPort } from "@/lib/enquiryPortIndex"

export const maxDuration = 60

const MAX_TEXT_LENGTH = 20_000
type ParserAiSource = "enquiryworksheet" | "spc"

type ParserAiPayload = {
  source?: unknown
  context?: unknown
  rawText?: unknown
  cleanedText?: unknown
  parserOutput?: unknown
  currentOutput?: unknown
  fields?: unknown
  manualVlsfoMaxRemarks?: unknown
}

type ParserAiDraft = {
  correctedOutput: string
  vesselName: string
  imo: string
  port: string
  buyer: string
  eta: string
  hsfo: string
  vlsfo: string
  lsmgo: string
  remarks: string
  vlsfoMaxRemarks: VlsfoMaxRemark[]
  confidence: number
  warnings: string[]
}

type ParserImoLookupDraft = {
  imo: string
  confidence: number
  warning: string
}

type ParserAiSourceLink = {
  title: string
  url: string
}

class HttpError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const PARSER_AI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    correctedOutput: { type: "string" },
    vesselName: { type: "string" },
    imo: { type: "string" },
    port: { type: "string" },
    buyer: { type: "string" },
    eta: { type: "string" },
    hsfo: { type: "string" },
    vlsfo: { type: "string" },
    lsmgo: { type: "string" },
    remarks: { type: "string" },
    vlsfoMaxRemarks: {
      type: "array",
      items: { type: "string", enum: ["80cst min", "80cst max", "120cst max", "180cst max"] },
    },
    confidence: { type: "number" },
    warnings: { type: "array", items: { type: "string" } },
  },
  required: [
    "correctedOutput",
    "vesselName",
    "imo",
    "port",
    "buyer",
    "eta",
    "hsfo",
    "vlsfo",
    "lsmgo",
    "remarks",
    "vlsfoMaxRemarks",
    "confidence",
    "warnings",
  ],
} as const

const PARSER_IMO_LOOKUP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    imo: { type: "string" },
    confidence: { type: "number" },
    warning: { type: "string" },
  },
  required: ["imo", "confidence", "warning"],
} as const

function asString(value: unknown, maxLength = MAX_TEXT_LENGTH) {
  return String(typeof value === "string" ? value : "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, maxLength)
}

function sourceFrom(value: unknown): ParserAiSource | null {
  return value === "enquiryworksheet" || value === "spc" ? value : null
}

function cleanText(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""
}

function cleanMultiline(value: unknown) {
  return typeof value === "string"
    ? value.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").trim()
    : ""
}

function cleanImo(value: unknown) {
  const imo = cleanText(value).replace(/\D/g, "").slice(0, 7)
  return isValidImo(imo) ? imo : ""
}

function cleanConfidence(value: unknown) {
  const confidence = typeof value === "number" && Number.isFinite(value) ? value : 0.5
  return Math.min(1, Math.max(0, confidence))
}

function cleanWarnings(value: unknown) {
  return Array.isArray(value) ? value.map(cleanText).filter(Boolean).slice(0, 8) : []
}

function uniqueWarnings(warnings: string[]) {
  return Array.from(new Set(warnings.map(cleanText).filter(Boolean))).slice(0, 8)
}

function isMissingImoWarning(warning: string) {
  return /^(?:the\s+)?imo\b/i.test(warning) &&
    /\b(?:not (?:provided|supplied|found|confirmed|available)|missing|could not be confirmed|unable to (?:confirm|find|verify))\b/i.test(warning) &&
    !/\b(?:invalid|checksum|check digit|mismatch|conflict|multiple|ambiguous|rmk|cbm|kl|quantity|date|port)\b/i.test(warning)
}

function cleanVlsfoMaxRemarks(value: unknown): VlsfoMaxRemark[] {
  if (!Array.isArray(value)) return []
  return Array.from(
    new Set(
      value.filter((item): item is VlsfoMaxRemark =>
        item === "80cst min" || item === "80cst max" || item === "120cst max" || item === "180cst max",
      ),
    ),
  )
}

function extractOutputText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return ""
  const source = payload as Record<string, unknown>
  if (typeof source.output_text === "string") return source.output_text

  const output = Array.isArray(source.output) ? source.output : []
  const chunks: string[] = []
  for (const item of output) {
    if (!item || typeof item !== "object") continue
    const content = (item as Record<string, unknown>).content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      const text = (part as Record<string, unknown>).text
      if (typeof text === "string") chunks.push(text)
    }
  }
  return chunks.join("\n").trim()
}

function addSourceLink(links: ParserAiSourceLink[], value: unknown) {
  if (!value || typeof value !== "object") return
  const record = value as Record<string, unknown>
  const nested = record.url_citation && typeof record.url_citation === "object"
    ? record.url_citation as Record<string, unknown>
    : record
  const url = cleanText(nested.url)
  if (!url || links.some((link) => link.url === url)) return
  links.push({
    title: cleanText(nested.title) || url,
    url,
  })
}

function extractWebSourceLinks(payload: unknown): ParserAiSourceLink[] {
  if (!payload || typeof payload !== "object") return []
  const output = Array.isArray((payload as Record<string, unknown>).output)
    ? (payload as Record<string, unknown>).output as unknown[]
    : []
  const links: ParserAiSourceLink[] = []

  for (const item of output) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const content = Array.isArray(record.content) ? record.content : []
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      const annotations = Array.isArray((part as Record<string, unknown>).annotations)
        ? (part as Record<string, unknown>).annotations as unknown[]
        : []
      annotations.forEach((annotation) => addSourceLink(links, annotation))
    }

    const action = record.action && typeof record.action === "object"
      ? record.action as Record<string, unknown>
      : {}
    const sources = Array.isArray(action.sources) ? action.sources : []
    sources.forEach((source) => addSourceLink(links, source))
  }

  return links.slice(0, 3)
}

function getAiErrorMessage(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object") return fallback
  const error = (payload as Record<string, unknown>).error
  if (error && typeof error === "object") {
    const message = cleanText((error as Record<string, unknown>).message)
    if (message) return message
  }
  return fallback
}

function normalizeDraft(value: unknown): ParserAiDraft {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  const vlsfoMaxRemarks = cleanVlsfoMaxRemarks(source.vlsfoMaxRemarks)
  const correctedOutput = cleanMultiline(source.correctedOutput)

  return {
    correctedOutput,
    vesselName: cleanText(source.vesselName),
    imo: cleanImo(source.imo),
    port: cleanText(source.port).toLowerCase(),
    buyer: cleanText(source.buyer).toUpperCase(),
    eta: cleanText(source.eta).toLowerCase(),
    hsfo: cleanText(source.hsfo),
    vlsfo: cleanText(source.vlsfo),
    lsmgo: cleanText(source.lsmgo),
    remarks: cleanText(source.remarks).toLowerCase(),
    vlsfoMaxRemarks,
    confidence: cleanConfidence(source.confidence),
    warnings: cleanWarnings(source.warnings),
  }
}

function normalizeImoLookupDraft(value: unknown): ParserImoLookupDraft {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  return {
    imo: cleanImo(source.imo),
    confidence: cleanConfidence(source.confidence),
    warning: cleanText(source.warning),
  }
}

function injectImoIntoSlashOutput(output: string, imo: string, vesselName: string) {
  const cleanOutput = cleanText(output)
  if (!cleanOutput || !imo || /\b\d{7}\b/.test(cleanOutput)) return output

  const parts = cleanOutput
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
  const firstPart = parts[0] || cleanText(vesselName).toLowerCase()
  if (!firstPart) return output

  return [firstPart, imo, ...parts.slice(1)].filter(Boolean).join(" / ")
}

function stripImoFromSlashOutput(output: string, imo: string) {
  if (!output || !imo) return output
  return output
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== imo)
    .join(" / ")
}

const MONTH_PATTERN =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"

const DATE_ONLY_PATTERNS = [
  new RegExp(`^\\d{1,2}(?:\\s*(?:-|to|/)\\s*\\d{1,2})?\\s*${MONTH_PATTERN}\\b(?:\\s*,?\\s*\\d{2,4})?$`, "i"),
  new RegExp(`^${MONTH_PATTERN}\\s*\\d{1,2}(?:\\s*(?:-|to|/)\\s*\\d{1,2})?(?:\\s*,?\\s*\\d{2,4})?$`, "i"),
]

const DATE_EXPRESSION_PATTERN = new RegExp(
  `(?:\\d{1,2}\\s*(?:-|to|/)\\s*\\d{1,2}\\s*${MONTH_PATTERN}\\b|\\d{1,2}\\s*${MONTH_PATTERN}\\b|${MONTH_PATTERN}\\s*\\d{1,2})`,
  "i",
)

const NON_DATE_ONLY_TOKEN_PATTERN =
  /\b(?:vlsfo|lsfo|hsfo|hfo|ifo|lsmgo|mgo|mdo|dma|dmb|cst|mt|mts|kl|cbm|rmk|remarks?|account|buyer|imo)\b/i

function displayPortForShortenedOutput(value: string) {
  const normalized = cleanText(value).toLowerCase()
  return normalized === "hong kong" || normalized === "hongkong" || normalized === "hkg" || normalized === "香港"
    ? "hk"
    : normalized
}

function isDateOnlySegment(value: string) {
  const normalized = cleanText(value).toLowerCase()
  if (!normalized || NON_DATE_ONLY_TOKEN_PATTERN.test(normalized)) return false
  return DATE_ONLY_PATTERNS.some((pattern) => pattern.test(normalized))
}

function getPortOnlySegment(value: string) {
  const normalized = cleanText(value).toLowerCase()
  if (!normalized || /\d/.test(normalized)) return ""
  const indexed = normalizeIndexedEnquiryPort(normalized, { includeShortAliases: true })
  if (indexed) return displayPortForShortenedOutput(indexed)

  const beforeComma = normalized.split(/[,，]/)[0] || normalized
  const withoutCountry = beforeComma
    .replace(/\s+(?:china|taiwan|korea|south korea|malaysia|japan|indonesia|thailand|vietnam|viet nam|uae|united arab emirates|india|singapore)$/i, "")
    .trim()
  const port =
    extractEnquiryPort(normalized) ||
    extractEnquiryPort(beforeComma) ||
    extractEnquiryPort(withoutCountry)
  if (!port) return ""

  const displayPort = displayPortForShortenedOutput(port)
  if (displayPortForShortenedOutput(normalized) === displayPort) return displayPort
  if (displayPortForShortenedOutput(withoutCountry) === displayPort) return displayPort

  return displayPortForShortenedOutput(beforeComma) === displayPort ? displayPort : ""
}

function normalizeWorksheetScheduleSegment(value: string) {
  const normalized = cleanText(value)
  const date = DATE_EXPRESSION_PATTERN.exec(normalized)
  if (date && date.index > 0) {
    const prefix = normalized.slice(0, date.index).trim()
    const port = normalizeIndexedEnquiryPort(prefix, { includeShortAliases: true }) || extractEnquiryPort(prefix)
    if (port) return `${displayPortForShortenedOutput(port)} ${normalized.slice(date.index)}`
  }
  if (!normalized || extractEnquiryPort(normalized) !== "hong kong") return normalized
  if (!DATE_EXPRESSION_PATTERN.test(normalized)) return normalized

  return normalized.replace(/^(?:(?:hong\s*kong|hongkong|hkg|hk)\b\s*|香港\s*)/i, "hk ")
}

function normalizeEnquiryWorksheetAiOutput(output: string) {
  const parts = cleanText(output)
    .split("/")
    .map((part) => cleanText(part))
    .filter(Boolean)

  const normalized: string[] = []
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const next = parts[index + 1] || ""
    const port = getPortOnlySegment(part)
    const compactImo = part.match(/^imo\s*[:#.-]?\s*(\d{7})$/i)

    if (compactImo && isValidImo(compactImo[1])) {
      normalized.push(compactImo[1])
      continue
    }

    if (port && isDateOnlySegment(next)) {
      normalized.push(`${port} ${next.toLowerCase()}`)
      index += 1
      continue
    }

    normalized.push(normalizeEnquiryQuantityText(normalizeWorksheetScheduleSegment(part)))
  }

  return normalized.join(" / ")
}

function textContainsImo(imo: string, ...values: string[]) {
  if (!imo) return false
  return values.some((value) => new RegExp(`(^|\\D)${imo}(?=$|\\D)`).test(value))
}

function compactLookupText(value: string) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g, "")
}

function sourceSupportsImo(source: ParserAiSourceLink, vesselName: string, imo: string) {
  const sourceText = `${source.title} ${source.url}`
  return sourceText.includes(imo) && compactLookupText(sourceText).includes(compactLookupText(vesselName))
}

function getHongKongDateKey() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date())

  const year = parts.find((part) => part.type === "year")?.value || "2026"
  const month = parts.find((part) => part.type === "month")?.value || "01"
  const day = parts.find((part) => part.type === "day")?.value || "01"
  return `${year}-${month}-${day}`
}

function buildInstructions(source: ParserAiSource) {
  const today = getHongKongDateKey()
  const sourceRule = source === "spc"
    ? "SPC correctedOutput must be uppercase and follow VESSEL (IMO) / PORT / DATE / QUANTITY MT HSFO RMG380 (3.5%) / QUANTITY MT VLSFO (0.5%) / QUANTITY MT LSMGO (0.1%). Recognize Singapore, Spore, Sing, SG, SGP, SIN, and 新加坡 as SG. Default the port field to SG only when no port is present. Keep a recognized non-Singapore port. Leave buyer empty. Do not auto-detect SPC remarks."
    : "Enquiryworksheet output must include port when known, including Singapore. Combine port and date into one slash segment, e.g. vessel / imo / taichung 10 - 14 jul / vlsfo 80mts, never vessel / imo / taichung / 10 - 14 jul / vlsfo 80mts. Return buyer only in the buyer field, not inside correctedOutput."

  return [
    "You correct bunker enquiry parser output for FCUNO/SPC users.",
    `Today is ${today} in Asia/Hong_Kong. Resolve missing months only when the input makes that unavoidable.`,
    sourceRule,
    "Return one corrected slash-separated enquiry line in correctedOutput.",
    "Do not invent vessel name, port, buyer, date, product, or quantity. Use empty strings and warnings when unclear.",
    "The raw enquiry is authoritative. If current fields or parser output conflict with the raw enquiry, correct them from the raw enquiry instead of preserving the existing field.",
    "Never use an explicit port name as the vessel name or as the vessel name for IMO lookup. A standalone ship-like name immediately before a labelled port field is the vessel name.",
    "For IMO, first extract it from the input. If no IMO is written but the vessel name is clear, you may provide the IMO from strong vessel knowledge only when highly confident; otherwise leave IMO empty and add a warning.",
    source === "spc" ? "Use uppercase throughout SPC correctedOutput." : "Use lower-case vessel, port, eta, vlsfo, and lsmgo in correctedOutput. Use HSFO uppercase.",
    "Remove generic MV, M/V, MT, and M/T prefixes from the vessel name in correctedOutput.",
    "Remove vessel-type annotations such as (Chemical tanker, IMO: 9304291) from the vessel name, retaining the actual name and supplied IMO in their own fields.",
    "For enquiryworksheet, use hk in correctedOutput for HK, HKG, Hong Kong, Hongkong, and 香港.",
    "The Chinese place name 新加坡 explicitly means Singapore. For SPC, render it as the separate SG port segment; do not warn that the port is missing when it appears.",
    "Prefer these port spellings: busan, yosu, port klang, inchon.",
    "Demand port is an explicit delivery-port label. Normalize Gibralter to gibraltar and recognize Malta. Preserve Shanghai, Wai Gao Qiao as shanghai (wai gao qiao) in the port field and output; this is a terminal qualifier. A standalone HONG KONG (SLA) port line becomes hk in worksheet output; SLA is a note, not part of the port name.",
    "A quote-request introduction may share a line with an explicit ship prefix: Pls quote us the flwg: MV. Xin Hai Tong 32 names XIN HAI TONG 32. Never use Brgds, Regards or another email signoff as the vessel name.",
    "Normalize mass quantities to mts and add thousands separators, e.g. 100mt -> 100mts, 1000mt -> 1,000mts, and 880-1000mt -> 880-1,000mts. Preserve explicit KL as kl and CBM as cbm; never convert a volume unit into mts.",
    "Quantity fields hsfo, vlsfo, and lsmgo must contain the quantity only, without repeating the fuel name.",
    "Use the calendar year to interpret dates but omit the year from correctedOutput.",
    "An explicit month always overrides the current month: Oct-7-14th means 7 - 14 oct. Recover an obvious split ordinal in a dated window: 8th sep-1 3th sep means 8 - 13 sep.",
    "A day/day followed by a month is a delivery range: 1/5 aug means 1 - 5 aug, never 5 jan or only 5 aug.",
    "A numeric M.D-M.D or M/D-M/D expression without a year is month-first: ETA9.2-9.12 means 2 - 12 sep, and 8/31-9/1 means 31 aug - 1 sep.",
    "ATA is an arrival event equivalent to ETA. ATA/ETD: 7 sep/18 sep is one delivery window, 7 - 18 sep. When ETA, ETB, and ETD are all present, use the ETA start through the ETD end as one delivery window.",
    "Viscosity and specification numbers such as VLSFO 380, RMG 380, 380 CST, 380 Centistoke, and ISO 8217 are not quantities. Prefer the number explicitly paired with MT, MTS, CBM, KL, tons, or Chinese quantity units.",
    "Qtty is a quantity label equivalent to QTY. A single-fuel SPEC row followed by Qtty: 150 MT is an order for that fuel, not just background specifications. For example SPEC: VLSFO : ISO 8217 - 2010 (SULFUR BELOW 0.5%) RMG380CST followed by Qtty: 150 MT means VLSFO 150mts; never use 8217, 2010, 0.5, or 380 as its quantity.",
    "Omit the eta label when ETA is the only event type. In a Grades and Quantities offer template, render explicit ETA and ETD as one delivery range, e.g. kaohsiung 3 - 7 aug. Otherwise preserve multiple event labels and normalize ETS to etd, e.g. inchon eta 27 jul, etd 29 jul.",
    "When multiple candidate ports are listed, include every port and its own window in one schedule segment joined by uppercase OR. Copy each port name from the raw enquiry exactly before normalizing its spelling; never substitute a different port.",
    "When the raw enquiry explicitly labels alternative Case 1, Case 2, and similar choices, join their port/date schedules with uppercase OR instead of and, and do not repeat identical fuel quantities.",
    "Preserve Busan New Port as busan new port; do not shorten it to busan. Normalize an open-ended numeric date such as 7/28~ to 28 jul and omit the dangling tilde when no end date is supplied.",
    "Read a complete slash or dot numeric date with a trailing year as day/month/year when both orders are possible (09/12/26 = 9 Dec); use month/day when the second number is above 12. Mention genuinely ambiguous dates for confirmation; do not use the year as an end day.",
    "Classify explicit VLSFO/VSLFO/LSMFO/LSFO/0.5 as VLSFO. Treat VSLFO as a typo for VLSFO and LS200CST as low-sulphur VLSFO. Do not convert VLSFO into HSFO because of nearby quantity numbers.",
    "RMG180, RMG380, 120CST, and 180CST alone do not prove sulphur class. Use the explicit VLSFO/LSFO/0.5 or HSFO/HFO/IFO/3.5 context; 3.5% RMG380 is HSFO.",
    "RMG 380 with explicit 0.5% sulphur is VLSFO, never HSFO.",
    "In Grade: VLSFO(0.5% Max) 300mt // LSMGO(0.1% Max) 110mt, retain both quantities as VLSFO 300mt and LSMGO 110mt. Parenthesized sulphur specifications do not end the quantity clause. At: Pasir Gudang is an explicit port field.",
    "A repeated sulphur-only fuel specification belongs to its preceding product block. In QTY 392 MTNS / PROD VLSFO / SPEC VLSFO MAX 0.5% SULF / QTY 8 MTNS / PROD MARINE GAS OIL, VLSFO is 392mt and LSMGO is 8mt; never give the later quantity to both products.",
    "Classify HSFO/HFO/IFO/3.5 as HSFO only when explicitly present as a fuel/spec, not when 3 or 5 appears in dates or quantities.",
    "Classify LSMGO/MGO/MDO/DMA/DMB/LEMGO/GAS OIL as lsmgo. Order fuel segments as HSFO, vlsfo, then lsmgo regardless of their order in the raw enquiry.",
    "Do not infer or add 80CST MIN, 80CST MAX, 120CST MAX or 180CST MAX automatically. Preserve only values explicitly listed in Manual VLSFO remarks; the user controls these manually.",
    "If RMK, CBM, or KL appears, add a warning.",
    "Return vlsfoMaxRemarks as lower-case enum values only.",
  ].join("\n")
}

function buildFallbackOutput(
  source: ParserAiSource,
  rawText: string,
  cleanedText: string,
  draft: ParserAiDraft,
) {
  const sourceText = cleanedText || rawText
  const vlsfoMaxRemarks = draft.vlsfoMaxRemarks.length
    ? draft.vlsfoMaxRemarks
    : detectVlsfoMaxRemarks(draft.correctedOutput)

  if (source === "spc") {
    const standard = buildSpcStandardEnquiry({
      vesselName: draft.vesselName,
      imo: draft.imo,
      port: draft.port,
      eta: draft.eta,
      hsfo: draft.hsfo,
      vlsfo: draft.vlsfo,
      lsmgo: draft.lsmgo,
      remarks: draft.remarks,
      vlsfoMaxRemarks,
    })
    return cleanSpcEnquiryText(standard || draft.correctedOutput)
  }

  if (draft.correctedOutput) return draft.correctedOutput

  return buildShortenedEnquiry(
    sourceText,
    draft.vesselName,
    draft.imo,
    vlsfoMaxRemarks,
    {
      autoDetectVlsfoRemarks: false,
      includePort: true,
      port: draft.port,
    },
  )
}

function normalizedFuelQuantity(value: string) {
  return cleanText(value).toLowerCase().replace(/[\s,]/g, "")
}

function reconcileExplicitSpcFuels(sourceText: string, draft: ParserAiDraft) {
  const explicit = extractExplicitSpcFuelFields(sourceText)
  if (!explicit.hsfo && !explicit.vlsfo && !explicit.lsmgo) return draft

  let hsfo = explicit.hsfo || draft.hsfo
  const vlsfo = explicit.vlsfo || draft.vlsfo
  const lsmgo = explicit.lsmgo || draft.lsmgo

  if (
    explicit.vlsfo &&
    !explicit.hsfo &&
    normalizedFuelQuantity(hsfo) === normalizedFuelQuantity(explicit.vlsfo)
  ) {
    hsfo = ""
  }

  const warnings = explicit.vlsfo && !explicit.hsfo
    ? draft.warnings.filter((warning) =>
        !/(?:\blsfo\b.*\bhsfo\b|\bhsfo\b.*\blsfo\b)/i.test(warning),
      )
    : draft.warnings

  return { ...draft, hsfo, vlsfo, lsmgo, warnings }
}

function explicitSlashDateRange(sourceText: string) {
  const month = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
  const match = sourceText.match(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s*\\/\\s*\\d{1,2}(?:st|nd|rd|th)?\\s*(?:of\\s+)?(?:${month})\\b`, "i"))
  return match ? findEnquiryDates(match[0])[0] || "" : ""
}

function applyExplicitWorksheetDateRange(output: string, sourceText: string, portValue: string) {
  const dateRange = explicitSlashDateRange(sourceText)
  if (!dateRange) return { output, dateRange: "" }

  const port = displayPortForShortenedOutput(portValue || extractEnquiryPort(sourceText))
  const schedule = [port, dateRange].filter(Boolean).join(" ")
  const parts = cleanText(output).split("/").map(cleanText).filter(Boolean)
  const scheduleIndex = parts.findIndex((part, index) => index > 0 && DATE_EXPRESSION_PATTERN.test(part))
  if (scheduleIndex >= 0) parts[scheduleIndex] = schedule

  return {
    output: scheduleIndex >= 0 ? parts.join(" / ") : output,
    dateRange,
  }
}

function reconcileReversedNumericEta(sourceText: string, draft: ParserAiDraft) {
  const match = sourceText.match(/^[ \t]*(?:(?:eta|date|delivery date)[ \t]*:?[ \t]*)?(\d{1,2})([./])(\d{1,2})\2(\d{4}|\d{2})[ \t]*$/im)
  if (!match || Number(match[1]) > 12 || Number(match[3]) > 12 || Number(match[1]) === Number(match[3])) return draft
  const dates = findEnquiryDates(sourceText)
  const expected = findEnquiryDates(match[0])[0]
  const reversed = findEnquiryDates(`${match[3]}/${match[1]}/${match[4]}`)[0]
  if (!expected || !reversed || dates.length !== 1 || dates[0] !== expected ||
    cleanText(draft.eta).toLowerCase().replace(/^sg\s+/, "") !== reversed) return draft
  const tail = new RegExp(`\\b${reversed}$`, "i")
  const correctedOutput = draft.correctedOutput.split("/").map((part, index) =>
    index > 0 && findEnquiryDates(part).join() === reversed ? part.trimEnd().replace(tail, expected) : part)
  return { ...draft, eta: draft.eta.trim().replace(tail, expected), correctedOutput: correctedOutput.map(part => part.trim()).join(" / ") }
}

function normalizeOutputForSource(
  source: ParserAiSource,
  rawText: string,
  cleanedText: string,
  draft: ParserAiDraft,
) {
  const sourceText = cleanedText || rawText
  let reconciledDraft = source === "spc"
    ? reconcileExplicitSpcFuels(sourceText, draft)
    : draft
  reconciledDraft = reconcileReversedNumericEta(sourceText, reconciledDraft)
  const deterministicGuess = parseEnquiryWorksheetGuess(sourceText, {
    detectBuyer: source !== "spc",
  })
  const comparedPort = reconciledDraft.port || deterministicGuess.port
  const draftVesselIsPort = Boolean(
    reconciledDraft.vesselName &&
    comparedPort &&
    compactLookupText(reconciledDraft.vesselName) === compactLookupText(comparedPort),
  )
  if (deterministicGuess.vesselName && (!reconciledDraft.vesselName || draftVesselIsPort)) {
    reconciledDraft = {
      ...reconciledDraft,
      vesselName: deterministicGuess.vesselName,
      correctedOutput: draftVesselIsPort ? "" : reconciledDraft.correctedOutput,
    }
  }
  if (source === "spc") {
    const sourceEta = parseSpcEnquiryText(
      rawText || cleanedText,
      reconciledDraft.vlsfoMaxRemarks,
    ).eta
    if (/^sg\b/i.test(sourceEta)) {
      reconciledDraft = {
        ...reconciledDraft,
        eta: ensureSpcSingaporeEta(reconciledDraft.eta || sourceEta),
      }
    }
  }
  const correctedOutput = buildFallbackOutput(source, rawText, cleanedText, reconciledDraft)
  const vlsfoMaxRemarks = reconciledDraft.vlsfoMaxRemarks.length
    ? reconciledDraft.vlsfoMaxRemarks
    : detectVlsfoMaxRemarks(correctedOutput)

  if (source === "spc") {
    const parsed = parseSpcEnquiryText(correctedOutput, vlsfoMaxRemarks)
    return {
      ...reconciledDraft,
      correctedOutput: parsed.standardText || correctedOutput,
      vesselName: reconciledDraft.vesselName || parsed.vesselName,
      imo: reconciledDraft.imo || parsed.imo,
      eta: reconciledDraft.eta || parsed.eta,
      hsfo: reconciledDraft.hsfo || parsed.hsfo,
      vlsfo: reconciledDraft.vlsfo || parsed.vlsfo,
      lsmgo: reconciledDraft.lsmgo || parsed.lsmgo,
      remarks: reconciledDraft.remarks || parsed.remarks,
      port: "",
      buyer: "",
      vlsfoMaxRemarks,
    }
  }

  const worksheetOutput = normalizeEnquiryWorksheetAiOutput(correctedOutput)
  const reconciledSchedule = applyExplicitWorksheetDateRange(
    worksheetOutput,
    sourceText,
    reconciledDraft.port,
  )
  const normalizedWorksheetOutput = reconciledSchedule.output
  const guess = parseEnquiryWorksheetGuess(normalizedWorksheetOutput)
  return {
    ...reconciledDraft,
    correctedOutput: normalizedWorksheetOutput,
    vesselName: reconciledDraft.vesselName || guess.vesselName,
    imo: reconciledDraft.imo || guess.imo,
    port: normalizeIndexedEnquiryPort(reconciledDraft.port, { includeShortAliases: true }) || extractEnquiryPort(reconciledDraft.port) || reconciledDraft.port || guess.port,
    buyer: reconciledDraft.buyer || guess.buyer,
    eta: reconciledSchedule.dateRange || reconciledDraft.eta,
    vlsfoMaxRemarks,
  }
}

function correctedOutputWithImo(
  source: ParserAiSource,
  rawText: string,
  cleanedText: string,
  draft: ParserAiDraft,
  imo: string,
) {
  const nextDraft = { ...draft, imo }
  if (source === "spc") {
    return cleanSpcEnquiryText(
      buildSpcStandardEnquiry({
        vesselName: nextDraft.vesselName,
        imo,
        port: nextDraft.port || parseSpcEnquiryText(nextDraft.correctedOutput).port,
        eta: nextDraft.eta,
        hsfo: nextDraft.hsfo,
        vlsfo: nextDraft.vlsfo,
        lsmgo: nextDraft.lsmgo,
        remarks: nextDraft.remarks,
        vlsfoMaxRemarks: nextDraft.vlsfoMaxRemarks,
      }) || injectImoIntoSlashOutput(nextDraft.correctedOutput, imo, nextDraft.vesselName),
    )
  }

  if (nextDraft.correctedOutput) {
    return normalizeEnquiryWorksheetAiOutput(
      injectImoIntoSlashOutput(nextDraft.correctedOutput, imo, nextDraft.vesselName),
    )
  }

  const sourceText = cleanedText || rawText
  return normalizeEnquiryWorksheetAiOutput(
    buildShortenedEnquiry(
      sourceText,
      nextDraft.vesselName,
      imo,
      nextDraft.vlsfoMaxRemarks,
      {
        autoDetectVlsfoRemarks: false,
        includePort: true,
        port: nextDraft.port,
      },
    ),
  )
}

async function lookupImoWithWebSearch(
  apiKey: string,
  model: string,
  vesselName: string,
  source: ParserAiSource,
) {
  const cleanedVessel = cleanText(vesselName)
  if (!cleanedVessel) return null

  try {
    const startedAt = Date.now()
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.OPENAI_IMO_LOOKUP_MODEL || model,
        store: false,
        instructions: [
          "Find the vessel IMO number from public web results.",
          "Use web search. Return an IMO only when one unique valid 7-digit IMO clearly matches the vessel name.",
          "If multiple vessels, multiple IMO candidates, no match, or weak evidence, return an empty IMO.",
          "If returning an IMO, set warning to exactly: IMO found by web search; please double check.",
        ].join("\n"),
        tools: [{ type: "web_search", search_context_size: "low" }],
        tool_choice: "required",
        include: ["web_search_call.action.sources"],
        input: `Vessel name: ${cleanedVessel}\nSearch query: "${cleanedVessel}" vessel IMO`,
        text: {
          format: {
            type: "json_schema",
            name: "vessel_imo_lookup",
            strict: true,
            schema: PARSER_IMO_LOOKUP_SCHEMA,
          },
        },
      }),
    })

    const lookupPayload = await response.json().catch(() => ({}))
    await recordOpenAiUsage({
      pageId: source === "spc" ? "spc-buyer-enquiries" : "enquiry-worksheet",
      pagePath: source === "spc" ? "/spc/enquiries" : "/admin/enquiryworksheet",
      feature: "vessel-imo-web-search",
      model: process.env.OPENAI_IMO_LOOKUP_MODEL || model,
      httpStatus: response.status,
      durationMs: Date.now() - startedAt,
      payload: lookupPayload,
    })
    if (!response.ok) return null
    const outputText = extractOutputText(lookupPayload)
    if (!outputText) return null

    const draft = normalizeImoLookupDraft(JSON.parse(outputText))
    const sources = extractWebSourceLinks(lookupPayload)
    if (!draft.imo || draft.confidence < 0.6) return null
    if (!sources.some((source) => sourceSupportsImo(source, cleanedVessel, draft.imo))) return null
    return {
      imo: draft.imo,
      warning: draft.warning || "IMO found by web search; please double check.",
      sources,
    }
  } catch {
    return null
  }
}

async function requireAccess(source: ParserAiSource) {
  if (source === "spc") {
    await requireSpcPagePermission("spc-buyer-enquiries", "edit")
    return
  }

  await requireAdminPagePermission("enquiry-worksheet", "edit")
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "AI parser request failed."
  const status =
    error instanceof HttpError
      ? error.status
      : message === "Unauthorized"
        ? 401
        : message === "Forbidden"
          ? 403
          : 500

  return NextResponse.json({ message }, { status })
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as ParserAiPayload
    const source = sourceFrom(payload.source)
    if (!source) {
      return NextResponse.json({ message: "Parser source is required." }, { status: 400 })
    }

    await requireAccess(source)

    const rawText = asString(payload.rawText)
    const cleanedText = asString(payload.cleanedText)
    const parserOutput = asString(payload.parserOutput, 5_000)
    const currentOutput = asString(payload.currentOutput, 5_000)
    if (!rawText && !cleanedText) {
      return NextResponse.json({ message: "Raw enquiry is required." }, { status: 400 })
    }

    const apiKey = process.env.OPENAI_API_KEY
    if (!apiKey) {
      throw new HttpError("OPENAI_API_KEY is not configured.", 503)
    }

    const model = process.env.OPENAI_PARSER_MODEL || DEFAULT_PARSER_AI_MODEL
    const manualVlsfoMaxRemarks = cleanVlsfoMaxRemarks(payload.manualVlsfoMaxRemarks)
    const input = [
      `Source: ${source}`,
      `Context: ${cleanText(payload.context) || "parser-correction"}`,
      `Manual VLSFO max remarks: ${JSON.stringify(manualVlsfoMaxRemarks)}`,
      `Current fields JSON: ${JSON.stringify(payload.fields || {})}`,
      `Current deterministic parser output:\n${parserOutput || "(empty)"}`,
      `Current user-edited output:\n${currentOutput || "(empty)"}`,
      `Raw enquiry:\n${rawText || cleanedText}`,
      cleanedText && cleanedText !== rawText ? `Cleaned enquiry:\n${cleanedText}` : "",
    ].filter(Boolean).join("\n\n")

    const startedAt = Date.now()
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        store: false,
        instructions: buildInstructions(source),
        input,
        text: {
          format: {
            type: "json_schema",
            name: "bunker_parser_correction",
            strict: true,
            schema: PARSER_AI_SCHEMA,
          },
        },
      }),
    })

    const aiPayload = await response.json().catch(() => ({}))
    await recordOpenAiUsage({
      pageId: source === "spc" ? "spc-buyer-enquiries" : "enquiry-worksheet",
      pagePath: source === "spc" ? "/spc/enquiries" : "/admin/enquiryworksheet",
      feature: "parser-correction",
      model,
      httpStatus: response.status,
      durationMs: Date.now() - startedAt,
      payload: aiPayload,
    })
    if (!response.ok) {
      throw new HttpError(getAiErrorMessage(aiPayload, "OpenAI request failed."), response.status)
    }

    const outputText = extractOutputText(aiPayload)
    if (!outputText) throw new Error("OpenAI returned no parser correction.")

    let parsed: unknown
    try {
      parsed = JSON.parse(outputText)
    } catch {
      throw new Error("OpenAI returned an unreadable parser correction.")
    }

    const aiDraft = normalizeDraft(parsed)
    let draft = normalizeOutputForSource(
      source,
      rawText,
      cleanedText,
      {
        ...aiDraft,
        correctedOutput: applyVlsfoMaxRemarksToShortenedEnquiry(
          aiDraft.correctedOutput,
          manualVlsfoMaxRemarks,
        ),
        vlsfoMaxRemarks: manualVlsfoMaxRemarks,
      },
    )

    if (draft.imo && !textContainsImo(draft.imo, rawText, cleanedText, parserOutput, currentOutput)) {
      draft = {
        ...draft,
        imo: "",
        correctedOutput: stripImoFromSlashOutput(draft.correctedOutput, draft.imo),
      }
    }

    let imoSources: ParserAiSourceLink[] = []
    if (!draft.imo && draft.vesselName) {
      const imoLookup = await lookupImoWithWebSearch(apiKey, model, draft.vesselName, source)
      if (imoLookup?.imo) {
        imoSources = imoLookup.sources
        draft = {
          ...draft,
          imo: imoLookup.imo,
          correctedOutput: correctedOutputWithImo(source, rawText, cleanedText, draft, imoLookup.imo),
          warnings: uniqueWarnings([
            ...draft.warnings.filter((warning) => !isMissingImoWarning(warning)),
            imoLookup.warning,
          ]),
        }
      }
    }

    if (draft.imo && !textContainsImo(draft.imo, draft.correctedOutput)) {
      draft = {
        ...draft,
        correctedOutput: correctedOutputWithImo(source, rawText, cleanedText, draft, draft.imo),
      }
    }

    return NextResponse.json({
      success: true,
      source,
      model,
      correctedOutput: draft.correctedOutput,
      fields: {
        vesselName: draft.vesselName,
        imo: draft.imo,
        port: draft.port,
        buyer: draft.buyer,
        eta: draft.eta,
        hsfo: draft.hsfo,
        vlsfo: draft.vlsfo,
        lsmgo: draft.lsmgo,
        remarks: draft.remarks,
      },
      vlsfoMaxRemarks: draft.vlsfoMaxRemarks,
      confidence: draft.confidence,
      warnings: draft.warnings,
      imoSources,
    })
  } catch (error) {
    return errorResponse(error)
  }
}
