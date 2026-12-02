import { createHash } from "node:crypto"
export { snapshotStagingReceipt } from "./backupSnapshotCoverage.mjs"

type SnapshotReadResult = { data: unknown; error: unknown }

type SnapshotRead = (
  operation: () => PromiseLike<SnapshotReadResult>,
  operationName: string
) => Promise<unknown>

// The checkpoint counts all immutable rows. The captured ledger identifies its
// own subset. Only when those counts differ do we need a key-only storage scan.
export async function collectStoredSnapshotHashes(options: {
  referenced: ReadonlySet<string>
  expected: number
  readPage: (after: string | null, limit: number) => PromiseLike<SnapshotReadResult>
  retryRead: SnapshotRead
}): Promise<ReadonlySet<string>> {
  const { referenced, expected } = options
  if (!Number.isSafeInteger(expected) || expected < referenced.size) throw Error("Snapshot checkpoint is smaller than the ledger reference set.")
  // Each of these exact rows is still fetched and validated below; equal
  // cardinality is not used instead of checking existence, identity, or bytes.
  if (expected === referenced.size) return referenced
  const found = new Set<string>(), limit = 500
  let after: string | null = null
  for (;;) {
    const cursor: string | null = after
    const page = await options.retryRead(() => options.readPage(cursor, limit), "list immutable snapshot identities")
    if (!Array.isArray(page) || page.length > limit) throw Error("Invalid stored snapshot identity page.")
    if (!page.length) break
    for (const row of page) {
      const hash: unknown = row?.snapshot_sha256
      if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || (after !== null && hash <= after)) {
        throw Error("Invalid or unordered stored snapshot identity.")
      }
      found.add(hash)
      after = hash
    }
    if (found.size > expected) throw Error("Stored snapshot inventory exceeded the captured checkpoint.")
    // Continue even on short pages: a provider can cap results below our limit.
  }
  if (found.size !== expected) throw Error(`Expected ${expected} stored truth snapshot(s), found ${found.size}.`)
  for (const hash of referenced) if (!found.has(hash)) throw Error("A ledger-referenced snapshot is missing from storage.")
  return found
}

export async function streamTruthSnapshotsByHash(options: {
  readSnapshot: (hash: string) => PromiseLike<SnapshotReadResult>
  snapshotHashes: Iterable<string>
  retryRead: SnapshotRead
  appendRows: (rows: unknown[]) => Promise<void>
}) {
  const hashes = new Set<string>()
  for (const hash of options.snapshotHashes) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error("Stored truth snapshot identity is invalid.")
    }
    if (hashes.has(hash)) {
      throw new Error("Stored truth snapshot identity is duplicated.")
    }
    hashes.add(hash)
  }

  let exported = 0
  for (const hash of [...hashes].sort()) {
    // Snapshot documents are individually multi-megabyte. A row-count page of
    // 500 can make PostgREST aggregate the entire snapshot history at once.
    // Fetch the exact indexed identity, never unrelated history, one document
    // at a time; await its downstream write before requesting another.
    const data = await options.retryRead(
      () => options.readSnapshot(hash),
      `export outlook_exchange_truth_snapshots snapshot ${hash}`
    )
    if (!Array.isArray(data) || data.length !== 1) {
      throw new Error("Expected exactly one stored truth snapshot.")
    }
    const row: unknown = data[0]
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("Stored truth snapshot returned an invalid row.")
    }
    const snapshot = row as Record<string, unknown>
    if (snapshot.snapshot_sha256 !== hash) {
      throw new Error("Stored truth snapshot returned an unexpected identity.")
    }
    if (typeof snapshot.canonical_json !== "string" || !snapshot.canonical_json.length) {
      throw new Error("Stored truth snapshot canonical document is missing.")
    }
    const byteLength = Buffer.byteLength(snapshot.canonical_json, "utf8")
    if (!Number.isSafeInteger(snapshot.byte_length) || snapshot.byte_length !== byteLength) {
      throw new Error("Stored truth snapshot byte length does not match its document.")
    }
    if (createHash("sha256").update(snapshot.canonical_json, "utf8").digest("hex") !== hash) {
      throw new Error("Stored truth snapshot checksum does not match its identity.")
    }

    // Preserve every field and the existing hash-sorted section order. No
    // prefetch or Promise.all: bounded reads must honor writer backpressure.
    await options.appendRows([row])
    exported += 1
  }
  if (exported !== hashes.size) {
    throw new Error("Stored truth snapshot export is incomplete.")
  }
  return exported
}
