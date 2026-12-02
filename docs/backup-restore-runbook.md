# Backup and Restore Runbook

Last audited: 2026-07-29

Verification and coverage wording reviewed: 2026-09-24. This documentation
review did not perform a restore rehearsal; see the
[dated backup assessment](backup-evaluation-2026-09-24.md).

The daily JSON backup includes **every stored Exchange snapshot**, even if a
verification run saved it and stopped before linking it to the ledger. Those
rows are stored history, not certified contacts. For such archives,
`integrity.truth.exportedSnapshots.staged` (schema
`fcuno.backup-staged-snapshots/v1`) records their count and the SHA-256 of
their sorted lowercase hash identities, each followed by an ASCII newline.
The validator derives the same set from the exported rows and ledger. The
count-only format remains valid for older archives only when every snapshot
is linked. Missing references, incomplete storage coverage, changed source
checkpoints or incorrect bytes must still fail. No history is deleted, and
the daily JSON is not a substitute for the independent PostgreSQL restore.

## One-time private logical database rehearsal — 2026-10-23

A private full PostgreSQL logical export was restored into an isolated local
database. Final offline verification completed at **2026-10-23 05:07:13.579 UTC
(13:07:13.579 HKT)**. The
[redacted dated evidence](private-logical-recovery-rehearsal-2026-10-23.json)
records aggregate checks and receipt digests, not private archive locations,
credentials, database rows, or account details.

The 2,895,330,862-byte archive was rehashed before verification. All 126
full-table row-count and order-independent SHA-256 limb-sum fingerprints
matched the original same-snapshot source fingerprints. These are regression
fingerprints, not a cryptographic multiset proof. The original comparison
covered twelve metadata sections, the original database metadata, all seventeen
source-role copies with `NOLOGIN`, and all eight archived sequence states.
All 2,155 archive entries were accounted for with zero unaccounted entries.
The original selected lists covered 2,151 entries; the four additional
create-aware entries were two automatically applied database/property entries
and two exact offline ACL/comment restorations from the saved metadata.
Missing local ACLs and typed role settings were restored exactly before the
unchanged equality checks passed; no source metadata difference was waived.

The actual native source connection used certificate-verified client TLS, and
TLS on the source backend connection hop was also verified. Production remained
on managed PostgreSQL **17.6**. The isolated **17.11** runtime was not a production
upgrade. Original role copies remained `NOLOGIN`; the separate local
verification owner and local preload configuration were intentional environment
differences, not restored production sign-in credentials or hosted services.
All owned clients and the local database server were closed, and the temporary
password file was absent after verification.

The measured export took 192.782 seconds and the full local restore took 46.706
seconds. The final offline correction/verification took 13.119 seconds after
that restore; it was not a new export or another restore. These separate stage
durations are not a production recovery-time guarantee and do not include a
production cutover or external-system recovery.

This was **a one-time private logical database rehearsal**, not a recurring
PostgreSQL backup, a Supabase-managed physical backup/PITR restore, or a recovery
of the whole hosted Supabase platform. No production restore or engine upgrade
was performed. It did not restore Storage object bytes, Google Drive files,
external services, role passwords, or historical file versions. At this
rehearsal's completion, database-to-file correspondence had not yet been tested;
the separate dated metadata-only comparison below was completed later, not as
part of a Storage-byte restore. Historical file-version recovery remains
unproved. The separate 2026-10-21 media snapshot remains historical one-time
evidence; recurring media was not monitored during this rehearsal. See the
separate 2026-10-26 capability follow-up below. The recurring Drive JSON export
still retains only its latest two verified artifacts; this rehearsal changed no
schedule, retention, budget,
cost control, or backup-health policy.

## Separately gated recurring media capability — 2026-10-26

The current release adds a separate, cloud-only overnight uploaded-media
version-copy capability and a System Health check. Its source window is
02:00–06:00 Asia/Hong_Kong. It binds the complete current source inventory to
exact immutable GCS generations, reads copied/reused bytes and the manifest
back, and publishes a fenced, authenticated health receipt only after those
checks. New versions do not replace older retained copies. Retention remains
dry-run only; no automatic pruning is enabled.

A separate **2026-10-26 bucket-configuration check** removed the previous
noncurrent-object lifecycle Delete rule. Metadata readback showed no automatic
lifecycle deletion; versioning, enforced public-access prevention, uniform
bucket-level access and seven-day soft-delete protection were preserved.
Existing copies were not deleted. This is dated configuration evidence, not a
new file-byte availability check, restore test or successful overnight run.

This is an additive configured capability, **not proof of a first successful
overnight execution**. Check the current activation, verified run receipt,
current file coverage and deadline in System Health; this runbook is not a live
deployment or scheduler query. The dated 15-file snapshot and database rehearsal
above remain their own historical evidence. Neither certifies the new daily
schedule or a later changed-file copy.

Optional copying pauses for missing, invalid, stale or over-threshold budget
evidence. Existing copies and essential Drive backup work remain protected.
Billing information is delayed; the approved USD10 policy is not an exact
all-service spending ceiling. The existing daily JSON artifact policy is
unchanged. The separately approved weekly independent full PostgreSQL copy is
**not active**: a backup-only source connection must first be proven unable to
write database data. Four verified weeks are the planned retention, not recovery
points already available.

See [recurring-media-backup.md](recurring-media-backup.md) for the pinned cloud
resources, explicit activation gates, budget-message verification, retention
safeguards, schedule configuration, first-run evidence and rollback procedure.
Do not mark recurring protection complete before that live evidence exists.

## Recovery contract

FCUNO is the source of truth for the shared address book. The authoritative
desired state is held in:

- `shared_addressbook_contacts`
- `shared_addressbook_groups`
- `shared_addressbook_group_members`
- their user-change records in `audit_logs`
- the durable, mutable delivery state in `outlook_exchange_sync_queue`
- the immutable receipts and evidence in
  `outlook_exchange_sync_certifications`,
  `outlook_exchange_truth_snapshots`, and
  `outlook_exchange_truth_ledger`

Queue rows are operational state: they move through pending, processing,
completed, and failed states. Their significant transitions are captured in the
append-only truth ledger; the queue itself must not be treated as an immutable
audit record.

Microsoft Exchange is a rebuildable projection of that state. Exchange is
never used to overwrite FCUNO during recovery. A recovery is not complete
until a full Exchange reconciliation produces an exact-match certification and
a `full_projection_evidence` ledger entry.

The truth ledger is append-only and SHA-256 chained. A row records its exact
payload hash, the preceding entry hash, and any content-addressed source
snapshot it uses. This detects modification or deletion inside the retained
chain. Deleting only the tail cannot be detected from that shortened chain
alone; it is detected by comparing the expected external head anchor. A hash
chain inside one database is not by itself an independent backup, so the
external anchors below are part of the recovery contract.

## Daily off-site artifact

### Attendance DingTalk discrepancy evidence (migration 20261014044009)

The attendance import preserves corrected and missing DingTalk punch observations
in four private, append-only tables: the correction and omission ledgers plus
their separate resolution ledgers. From this migration head onward, a verified
Drive JSON artifact must include all four sections, even when they are empty.
The exporter reads them through a bounded service-only RPC. The backup mutation
fence covers inserts into every ledger, so an observation or resolution arriving
during export invalidates that attempt. The offline validator checks section
hashes, references to raw punches and people, resolution links, and that an open
discrepancy has no confirmed month.

### Separate annual attendance approvals (27 October 2026)

The additive `separate_attendance_annual_confirmations` capability stores annual
approvals in `attendance_annual_confirmations`, not in December monthly rows.
Its backup section, `attendanceAnnualConfirmations`, is included only when the
inventory RPC proves that exact applied migration name and every observed column
and the existing mutation-fence check passes. A newer, unrelated migration head
does not enable this section. New artifacts preserve the evidence as
`databaseInventory.attendanceSchema`; Drive stores the compact
`attendanceSchemaVersion` (`none` or `annual-v1`) within its private-property limits.
The schema proof is checked again after export. Historical artifacts without the
capability or annual table remain readable; missing installed tables, columns,
fences or claimed evidence fail validation rather than silently omitting records.

Offline validation checks each annual row's person reference, unique person/year,
year range, status, confirmation fields and nonnegative exact source revision.
It also rejects a confirmed year with an unresolved correction affecting either
the original or incoming person/year, or an unresolved missing punch in that year.
All four private anomaly/resolution sections remain required and unchanged.
This JSON export does **not** export the private source-revision singleton and is
not a full PostgreSQL restore. The REST restore remains disabled: do not reconstruct
confirmation freshness from a row revision or use this extension to reopen it.
The dated 126-table isolated recovery receipt remains historical evidence, not
proof that this later annual schema has already been restored or deployed.

Before enabling attendance confirmation after a whole-database restore, check
that all four private tables and their confirmation guard, source revision
triggers, and RPC grants were restored. Match their row counts to the chosen
validated artifact when one exists; review any unresolved discrepancy before
confirming its affected month. The JSON REST restore remains disabled because
it cannot recreate append-only evidence and transaction ordering safely.

Vercel calls `/api/backups/bunker-map-drive` every day at `19:02` UTC
(`03:02` the following day in Hong Kong), with retry opportunities at `20:02`
and `21:02` UTC (`04:02` and `05:02` HKT). Cron attempts skip when a recent
verified backup already covers the live schema. Each attempt has up to 20
minutes, including the Drive upload and receipt verification. Its exclusive
lock is normally released on exit and otherwise expires after 22 minutes.
The final scheduled attempt therefore has room to finish before the 06:10 HKT
full Exchange check and the 06:15 HKT backup deadline.

If PostgreSQL times out reading an audit-history page, the exporter retries
the same position with a smaller page (at most three reductions per run).
It never skips a row to get past a timeout. A persistent timeout fails the
attempt; a partial export cannot replace a verified copy.

The backup stores format-v2 JSON files in Google Drive under:

```text
Bunker Map Backups / Daily Supabase Backups
```

Only files named
`bunker-map-backup-*.json` are retention-managed. The newest two verified
files are retained, preserving the latest artifact and its immediate
verification predecessor. Older verified files are permanently deleted only
after the new artifact passes the route's export checks and upload-receipt
verification described below. An authorized administrator can also create a
copy immediately from System Health using `BACK UP NOW`.

The route uses `SUPABASE_SERVICE_ROLE_KEY` to read the backup data. It does not
fall back to the public anonymous key. Before publishing a new backup as
successful, the route compares Drive's returned MD5 checksum and byte length
with the values calculated from the outgoing JSON stream. It then marks that
artifact complete and prunes older verified files. The new artifact is not
downloaded and SHA-256 rechecked by that route before pruning. The route does
download and SHA-256 check its existing predecessor before starting a new
export; System Health performs the later full-byte checks described below.
During export, the paged data body is held in a bounded Brotli-compressed
temporary staging file and decompressed directly into the Drive upload stream.
The temporary file has no directory entry while it holds backup data. If
the process is killed mid-run, the operating system releases that space
when its file handles close; a retry cannot inherit a stranded archive.
The published artifact remains ordinary JSON, so existing validators and
restore evidence remain compatible while temporary storage no longer grows at
the full uncompressed database size.
System Health independently downloads the latest verified file and its
immediate verified predecessor, rechecks both artifacts and their Drive
application properties, and rejects a broken or skipped predecessor anchor.
Its backup check has a dedicated three-minute verification budget so these
full streamed byte checks remain reliable as the artifacts grow.
Unverified managed backup files are surfaced for review rather than silently
treated as valid recovery points.

### Backup-format-v2 integrity manifest

Every v2 artifact includes:

- `schemaVersion: 2`;
- a unique backup run ID, trigger source, requesting identity, live database
  migration head, and deployed commit;
- a database inventory proving that every live public table is either exported
  or explicitly classified as ephemeral;
- a hash reference to the preceding verified Drive backup (after the first v2
  artifact), forming a retention-spanning external artifact chain;
- a generated-at timestamp and declared row counts;
- every required data section, including Exchange certifications, snapshots,
  and the complete truth-ledger prefix captured by the backup;
- a SHA-256 for each data section;
- the SHA-256 of the complete artifact payload covered by the manifest;
- the captured database checkpoint: ledger row count, head sequence, head
  SHA-256, and latest full-certification/projection evidence.

Pricing receipt coverage is determined by exact applied migration **names** and
the observed receipt table/column schema, not by the maximum migration timestamp.
An unrelated, newer migration does not prove an earlier pricing migration was
installed. The inventory RPC reports the actual names and hosted versions; new
artifacts preserve the relevant evidence in `databaseInventory.pricingSchema`.
Their Drive metadata stores only the compact `pricingSchemaVersion` marker, not
the full migration history, keeping each property within Drive's size limit.
Missing installed receipt tables or recovery columns fail export and health
verification explicitly; never-installed pricing tables are not required.

Historical production artifacts without pricing receipts remain supported even
when their migration head is newer than the local pricing migration filenames.
A pre-extension file claiming receipt exports without exact schema evidence is
not certified by the automated validator: it needs manual recovery inspection.
No such pricing receipt schema had been deployed in the verified production
migration history when this extension was prepared. Never infer ownership or
recovery fields from dates, an empty receipt section, or the current live schema.

The checkpoint is taken before the export and defines its upper ledger bound.
The exported ledger must begin at the first entry and end at that exact head.
This is what lets the offline validator detect a missing tail, not only a
modified row in the middle.

The backup includes the application tables used by the map, price history,
remarks, legacy and current admin settings, email templates, FCUNO address book
and phonebook, CCINFO metadata, Audit Log, Exchange delivery/certification
evidence, SPC users/enquiries/fixtures/suppliers/presentation content/feedback
and mobile-delivery state,
the durable Event Calendar Google-sync outbox, WhatsApp conversations/messages,
parser reports, plus point-in-time exports from Google
Contacts and Google Calendar. `admin_users.password_hash` and
`spc_users.password_hash` are deliberately excluded and listed in
`databaseInventory.excludedCredentialFields`. Inspect `databaseInventory`,
`counts`, and `integrity.sections` rather than relying only on this prose.

`email_templates` is the sole restorable Outlook-template source. The former
`office_calendar_store` template payload is retained only under an explicitly
archived key and must never be promoted merely because the canonical table is
empty. `admin_sessions` is explicitly ephemeral: it is not exported or
restored, so every recovery invalidates active admin sessions by design.

A trusted artifact has zero `warnings`. Google export failures, an unregistered
live table, an inconsistent Exchange queue, or failed truth verification abort
the backup instead of producing a partially trusted file.

### Independent anchors

The FCUNO shared-address-book and Exchange projection truth is anchored outside
Supabase in two ways:

1. A successful full Exchange notice records the run ID, truth-ledger sequence
   and SHA-256, canonical Exchange-projection snapshot SHA-256, and raw FCUNO
   snapshot SHA-256.
2. The daily Drive artifact records and verifies the ledger head plus its own
   artifact and section hashes. Each artifact also names and hashes the
   preceding verified Drive file.

During an address-book incident, compare the latest trustworthy email receipt
with a Drive artifact at or after that run. The ledger entry at the emailed
sequence must have the emailed entry hash and snapshot hashes. A later Drive
head is expected; an absent or different anchored entry is not. The notice email
does not independently anchor unrelated FCUNO tables, Google exports, SPC data,
WhatsApp data, or CCINFO metadata; use the Drive artifact, managed database
backup, and their own system evidence for those records.

The validator prints the SHA-256 of the exact downloaded file bytes. Compare it
with the Drive file's `uploadedFileSha256` application property or the backup
route's successful response. For every artifact after the first v2 file, also
confirm that `previousVerifiedBackup` matches the preceding file's Drive ID,
name, artifact SHA-256, and uploaded-file SHA-256.

Email and Drive are independent evidence locations, not magical
tamper-proofing. Restrict deletion rights, retain mailbox history, protect the
Google and Microsoft administrator accounts with MFA, and investigate any
anchor mismatch before restoring or resuming synchronization.

The JSON contains business contact details, audit history, messages, and other
personal or commercially sensitive data even though password hashes are
excluded. Store the backup folder in a dedicated least-privilege location,
limit download and deletion rights, and review its access log periodically.

## File-content backup

CCINFO uploaded documents are stored as file contents in Google Drive under
`Manual Uploads`. The daily JSON contains their metadata, including
`drive_file_id`, `drive_url`, names, paths, and soft-delete state in
`cc_company_files` and `cc_entry_files`.

The JSON cannot recreate those file bytes. The independent Google Cloud Storage
copy is documented in
[google-cloud-drive-file-backup.md](google-cloud-drive-file-backup.md), and its
latest manifest is monitored by System Health.

SPC presentation video and narration bytes are stored separately in the private
Supabase bucket `spc-presentation-media`. The JSON exports their table metadata,
not their bytes, and the Drive-to-GCS job does not copy that bucket. On
2026-09-24 the live inventory contained 15 objects totaling 224,309,367 bytes;
an independent backup and restore test for those bytes was not established by
this review. Do not treat a healthy Drive backup as proof of their recovery.

**2026-10-21 follow-up:** a separate one-time snapshot copied all 15 media files
(224,309,367 bytes) to private Google Cloud Storage. The copy's read-back and a
second independent read-only check matched SHA-256 and CRC32C at the exact
stored generations. Its manifest maps the snapshot to the two database
archives retained at the time; historical file-version matching remains
unproved. At that date, temporary source access was off, no recurring media
backup was scheduled, and System Health did not monitor this media snapshot.
This was not a whole-database restore or a timed recovery rehearsal. See the
[dated rollout evidence and limits](storage-media-backup-source-implementation.md#verified-one-time-rollout--2026-10-21)
before relying on this snapshot.

**2026-10-23 correspondence follow-up:** at 08:16:09.402 UTC (16:16:09.402 HKT),
an offline comparison of the accepted V9 logical database archive confirmed
that all 15 recorded file identities, versions and sizes (224,309,367 bytes)
exactly matched the inventory of the immutable copies whose SHA-256 and CRC32C
were verified on 2026-10-21. One `storage.objects` archive entry was read;
no new export, database start, cloud request, credential or file-byte download
was needed. The aggregate result and private acceptance-receipt digest are in
the [redacted dated evidence](private-logical-recovery-rehearsal-2026-10-23.json).
This establishes only the exact versions recorded by that V9 snapshot. It is
not a new cloud-availability check, Storage-byte restoration, proof for older
database snapshots or uploads after V9, recurring media backup, managed
physical/PITR recovery or a recovery-time guarantee. The historical evidence
above remains dated: neither the one-time copy nor that metadata-only check
enabled a recurring schedule or monitoring. The separate
[2026-10-26 capability](#separately-gated-recurring-media-capability--2026-10-26)
does not retroactively expand either dated result.

Google Calendar remains its own live system; the archive includes its API export.
The FC Uno Phonebook source is Supabase, and phone sync uses CardDAV. New Drive
JSON archives declare `externalSourcePolicy: "calendar-only/v1"` in the hashed
header and Drive verification metadata. They do not read the retired Google
Contacts mirror or back up unrelated contacts in that Google account. Older
archives without the marker retain their original validation contract, including
the Google Contacts section. This change does not delete Google contacts, edit
existing archives, or change their normal retention. Google Drive remains the
live source for CCINFO file bytes; Google Cloud Storage is the independent copy.

## Supabase-managed backups and PITR

The Drive JSON is an independently verifiable logical archive. It is not a
replacement for a whole-database backup because it cannot, through the REST
API, reproduce PostgreSQL sequences, trigger creation order, grants, role
passwords, or the immutable truth tables exactly.

Supabase currently provides daily managed backups for Pro, Team, and Enterprise
projects with plan-dependent retention. They restore the whole database, cause
project downtime during restoration, do not restore deleted Storage API object
bytes, and do not retain passwords for custom roles. Confirm the production
project's current plan, available restore points, and most recent successful
backup in **Database > Backups**; do not infer availability from this
repository.

See the current
[Supabase Database Backups guide](https://supabase.com/docs/guides/platform/backups)
before a restore; plan limits and procedures can change.

Point-in-Time Recovery (PITR) is a paid add-on, requires at least a Small
compute add-on, and uses WAL archiving for a worst-case recovery point objective
of about two minutes. Enabling PITR replaces scheduled daily backups rather than
running alongside them. PITR is not enabled by this runbook or by application
code; enabling a paid service requires an explicit operational decision.

The safest recovery order is:

1. Supabase managed backup or PITR for exact whole-database recovery.
2. An owner-level `pg_dump`/`pg_restore` rehearsal when a current logical dump
   is available.
3. The validated Drive v2 JSON for independent integrity evidence and,
   only with reviewed owner-level tooling, last-resort business-data salvage.

## Non-destructive validation

Download a `bunker-map-backup-*.json` file and run:

```bash
npm run backup:validate -- /absolute/path/to/bunker-map-backup.json
```

The validator performs no writes. For v2 it verifies:

- required sections, declared counts, duplicate IDs, and major foreign keys;
- artifact and per-section SHA-256 values;
- every snapshot's exact UTF-8 byte length, canonical JSON SHA-256, kind,
  schema, and declared item counts;
- every ledger payload hash, canonical timestamp, exact hash material, entry
  hash, previous-entry link, snapshot reference, and uniqueness constraint;
- certification-to-raw-snapshot and projection-evidence pairing;
- the exported first entry and checkpoint head, including ledger count,
  sequence, and SHA-256, which detects a missing tail.

`RESULT: VALID` means the artifact is internally consistent with its
hash-covered content and captured database checkpoint. It does not prove that
the Google account, mailbox, or production database has never been compromised;
compare the independent anchors as well.

Do not restore a file that reports an error. Preserve the original bytes, record
its Drive file ID and SHA-256, and investigate the first reported mismatch.

## Exact recovery procedure

### 1. Contain and preserve

1. Stop FCUNO address-book writes and pause both incremental and scheduled full
   Exchange jobs. Record the incident time in UTC and HKT.
2. Do not delete, retry, or rewrite queue rows. Preserve the latest notice
   email, the latest two Drive artifacts around the incident, and their Drive
   file IDs.
3. Validate those artifacts locally. Record each artifact SHA-256, ledger head
   sequence/hash, and the latest certification run ID.
4. Select a recovery point before the first untrusted change, using the audit
   record, queue history, notice anchor, and available managed restore points.

### 2. Restore into an isolated project

Provision a separate recovery project. Never rehearse against production
project reference `gglyugbrnyvyfktgwert`.

For exact recovery, use one of these owner-level paths:

- restore/clone the chosen Supabase managed backup or PITR point; or
- restore a full owner-level PostgreSQL dump into the empty recovery database
  using the matching PostgreSQL client version and the Supabase database-owner
  connection, following
  [Supabase's backup/restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

A full logical dump must include pre-data, table data, sequences, and post-data
objects. Data is loaded before the immutable triggers are recreated, and
sequence values are restored, so the existing ledger rows and their order
remain exact. Do not pre-apply repository migrations on top of a full dump and
do not use a service-role REST client for this path.

For a populated recovery database whose applied migration head predates
`20260723121704_enforce_outlook_template_recipient_truth.sql`, migration replay
is a mandatory two-stage operation:

1. Apply repository migrations only through
   `20260723120455_outlook_template_recipient_truth.sql`.
2. Point the reconciliation command only at the isolated recovery project and
   run `npm run outlook-templates:reconcile`.
3. Require every `email_templates.recipient_resolution` value to be certified
   and non-empty, then continue with `20260723120726` and later migrations.

If the migration runner cannot pause at that boundary, stop and prepare a
reviewed owner-level recipient-resolution baseline before replaying
`20260723121704`. Never edit an already-applied migration or insert placeholder
recipient evidence to make a populated replay pass. An empty database may
replay the full chain normally.

If the v2 Drive JSON is the only surviving data source, stop and arrange a
reviewed owner-level recovery importer. The artifact contains enough evidence
to validate and salvage rows, but the repository deliberately has no automated
JSON-to-v2 restore because a REST upsert would create new trigger events and
could not recreate immutable rows or their sequence safely.

`scripts/restore-backup-to-recovery.mjs` therefore refuses every JSON REST
restore, including legacy files, before opening a Supabase client. It is a
fail-closed guard, not a supported restore path.

### 3. Verify the recovered database

Before allowing application or automation traffic:

1. Run `public.verify_outlook_exchange_truth_ledger()` with an owner/service
   account allowed to execute it. Require `integrityValid=true`,
   `referencesValid=true`, `operationallyConsistent=true`, and no first invalid
   ledger sequence, snapshot, or reference.
2. Point the reconciliation command only at the isolated recovery project, then
   run:

   ```bash
   npm run outlook-templates:reconcile
   ```

   After it completes, run
   `public.verify_outlook_template_recipient_truth()` and require schema
   `fcuno.outlook-template-recipient-truth/v2`, `valid=true`,
   `sourceTruthValid=true`, and zero `unresolved`, `stale`, and `invalidShape`
   templates. Its certification run ID, certified timestamp, source
   fingerprint, and queue counts must match
   `public.verify_outlook_exchange_truth_ledger()`. Missing or ambiguous
   recipients may keep `allTemplatesSendable=false`; review those exact
   literals and keep the affected templates blocked rather than guessing a
   recipient.

3. Match recovered table counts to the validated artifact or managed-backup
   evidence for the selected recovery point.
4. Match the recovered ledger head or the applicable earlier ledger entry to
   the preserved email and Drive anchors.
5. Confirm the latest certification's raw source snapshot, projection evidence,
   source fingerprint, and run ID pair correctly.
6. Confirm no unexpected `pending`, `processing`, or `failed` queue rows.
   Expected pending work must be understood before resuming the worker.
7. Verify CCINFO `drive_file_id` references against Google Drive and recover
   missing bytes from the independent Google Cloud Storage copy.
8. Exercise read-only application workflows and Audit Log/User Management in
   the isolated environment.

### 4. Rebuild Exchange from FCUNO

1. Keep FCUNO writes paused.
2. In a rehearsal, use compare-only/dry-run mode or an isolated Microsoft test
   tenant. Never point a historical recovery snapshot at the live Exchange
   directory. In a real incident, run a full live synchronization only after
   the recovered FCUNO state has been promoted and the user has explicitly
   approved that production change. Never seed FCUNO from Exchange.
3. Require global contact, group, and membership comparison to report an exact
   match, a stable source fence, zero mismatches, and zero invalid source rows.
4. Require a new immutable full certification and
   `full_projection_evidence` entry.
5. Preserve the resulting email notice and compare its ledger/snapshot hashes
   with the recovered database.

Only after both truth verifiers and all remaining checks pass should the user
approve a production cutover or a managed production restore. The template
reconciliation and v2 verifier are a hard gate: do not enable production
template writes, resume FCUNO writes, or restart the Exchange worker while any
placeholder, stale, or malformed recipient evidence remains. Resume FCUNO
writes first, then the incremental worker, and monitor the queue and next daily
Drive artifact.

## Periodic rehearsal

At least quarterly:

- validate the newest and one older Drive artifact;
- confirm exactly the newest two verified files are retained,
  their predecessor anchors are continuous, older managed files were moved only
  by permanent deletion, and no unrelated Drive files were touched;
- confirm the Supabase managed-backup/PITR status in the dashboard;
- perform an isolated owner-level restore rehearsal;
- verify the ledger and independent anchors;
- run a compare-only reconciliation against live Exchange, or a full
  reconciliation against an isolated Microsoft test tenant, without promoting
  the recovery project or mutating live Exchange.

Record the rehearsal date, selected backup, artifact SHA-256, ledger head,
restore duration, verification result, and operator in the operational audit
record.
