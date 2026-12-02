import { createHash } from "node:crypto"

// Storage commits before Exchange certification, so an interrupted run may
// leave valid immutable documents with no reference in the captured ledger.
// This receipt describes *storage only*. Only the ledger can prove certification.
export function snapshotStagingReceipt(stored, referenced) {
  const staged = []
  for (const hash of stored.keys()) {
    if (!referenced.has(hash)) staged.push(hash)
  }
  if (!staged.length) return undefined // preserve the original count-only wire format
  const digest = createHash("sha256")
  for (const hash of staged.sort()) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) throw Error("Invalid staged snapshot identity.")
    digest.update(hash + "\n", "ascii")
  }
  return { schema: "fcuno.backup-staged-snapshots/v1", count: staged.length, identitiesSha256: digest.digest("hex") }
}

export function matchesSnapshotStagingReceipt(declared, expected) {
  if (expected === undefined) return declared === undefined
  return declared !== null && typeof declared === "object" && !Array.isArray(declared) &&
    Object.keys(declared).length === 3 && ["schema", "count", "identitiesSha256"].every(key => Object.hasOwn(declared, key)) &&
    declared.schema === expected.schema && declared.count === expected.count && declared.identitiesSha256 === expected.identitiesSha256
}
