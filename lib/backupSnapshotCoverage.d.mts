export type SnapshotStagingReceipt = { schema: string; count: number; identitiesSha256: string }
export function snapshotStagingReceipt(stored: { keys(): IterableIterator<string> }, referenced: ReadonlySet<string>): SnapshotStagingReceipt | undefined
export function matchesSnapshotStagingReceipt(declared: unknown, expected: SnapshotStagingReceipt | undefined): boolean
