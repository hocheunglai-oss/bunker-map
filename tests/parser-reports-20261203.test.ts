import assert from "node:assert/strict"
import test from "node:test"
import { buildShortenedEnquiry, findEnquiryDates, normalizeRepeatedMassRanges } from "../lib/enquiryShortener"
import { extractEnquiryPort, isEnquiryBuyerLabel, isEnquiryPortLabel, parseEnquiryWorksheetGuess } from "../lib/enquiryWorksheetParser"
import { extractExplicitSpcFuelFields, parseSpcEnquiryText } from "../lib/spcEnquiryText"

function worksheet(raw: string) {
  const guess = parseEnquiryWorksheetGuess(raw)
  return buildShortenedEnquiry(raw, guess.vesselName, guess.imo, [], { includePort: true, port: guess.port })
}

test("an explicit Singapore inner anchorage counts as Singapore, without guessing from an agent", () => {
  const raw = "SAMPLE DAWN\nSINGAPORE inner anchorage\n300 mt VLSFO\n30 mt LSMGO\n25th Nov\nAGENT\nSAMPLE SHIPPING"
  assert.equal(worksheet(raw), "sample dawn / singapore 25 nov / vlsfo 300mts / lsmgo 30mts")
  assert.equal(parseSpcEnquiryText(raw).port, "SG")
  assert.equal(extractEnquiryPort("AGENT: Singapore inner anchorage services"), "")
  assert.equal(extractEnquiryPort("inner anchorage\nVLSFO 120MT"), "")
  for (const label of ["At: Singapore", "Place: Singapore", "Supply port: Singapore"]) assert.ok(isEnquiryPortLabel(label))
  assert.ok(isEnquiryBuyerLabel("For acct of: SAMPLE BUYER"))
  assert.equal(isEnquiryBuyerLabel("Accountant: SAMPLE"), false)
  assert.equal(isEnquiryPortLabel("Agent: Singapore"), false)
})

test("a complete numeric date is not a partial month-first date or a range ending in the year", () => {
  const raw = "Sample 09/12/26\nBusan\n9/12/26\n120mt VLSFO RMG380 2017 max Sulphur 0.5%"
  assert.equal(worksheet(raw), "sample 09 / busan 9 dec / vlsfo 120mts")
  assert.equal(parseSpcEnquiryText(raw).eta, "9 dec")
  for (const [eta, expected] of [
    ["ETA 09/12/26", ["9 dec"]], ["9/12/2026", ["9 dec"]], ["12/19/26", ["19 dec"]],
    ["19/12/26", ["19 dec"]], ["09/12/26 - 11/12/26", ["9 - 11 dec", "9 dec", "11 dec"]],
    ["09/12/26-11/12/26", ["9 - 11 dec", "9 dec", "11 dec"]], ["09/12/26-31/11/26", []],
    ["29/02/26", []], ["29/02/28", ["29 feb"]], ["31/11/2026", []],
  ] as const) assert.deepEqual(findEnquiryDates(eta), expected, eta)
})

test("both source adapters and SPC AI evidence retain both mass range endpoints", () => {
  for (const quantity of ["950MT-1000MT", "950 MTS to 1,000 MTS", "950 MT / 1000 MT"]) {
    const raw = "VESSEL: SAMPLE HORIZON\nBUNKER PORT: SINGAPORE\nETA: 16TH DEC-31ST DEC\nLSFO: " + quantity + "\nLSMGO:20MT\nRMG380 (ISO 8217: 2010 (e) standard)"
    assert.equal(worksheet(raw), "sample horizon / singapore 16 - 31 dec / vlsfo 950-1,000mts / lsmgo 20mts", quantity)
    assert.equal(parseSpcEnquiryText(raw).vlsfo, "950-1,000mts", quantity)
    assert.equal(extractExplicitSpcFuelFields(raw).vlsfo, "950-1,000mts", quantity)
  }
  const paired = "VESSEL: SAMPLE HORIZON\nGrades: VLSFO / LSMGO\nQTY: 150 MT / 60 MT"
  assert.equal(worksheet(paired), "sample horizon / vlsfo 150mts / lsmgo 60mts")
  for (const separate of ["VLSFO 100MT / 20MT LSMGO", "VLSFO 950MT-1000CBM", "VLSFO 100MT\n-20MT"]) {
    assert.equal(normalizeRepeatedMassRanges(separate), separate)
  }
})
