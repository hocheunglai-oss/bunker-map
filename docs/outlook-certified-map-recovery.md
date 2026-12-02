# Outlook template recipient verification

If the add-in says that its certified recipient map is unavailable, check the
authenticated map response, latest issued certificate, outstanding queue, and
the immutable result of each recent full run. Successful staging or an Azure
job marked Completed is not a published certificate. Never extend a certificate
or use a staged directory to fill recipients.

The usual full run starts at 06:10 Hong Kong time. Its final database request
has a 45-second limit inside the worker's 60-second request limit. It must
check the complete history before and after updating templates. Incremental
edits have no authority to publish a replacement.

## One owner-approved recovery outside the overnight window

1. Confirm explicit owner approval, the FCUNO project and Azure runbook
   identities, an expired/missing certificate, no active job or competing
   lease, and a settled delivery queue. Check the normal schedules for overlap.
2. Choose one new run UUID. Only the database owner may add it to the private
   recovery permit table. Set expiry no more than 15 minutes from approval.
   Never pre-fill the lease, change the window, or reset a consumed permit.
3. Dispatch the **existing published** full runbook once, supplying that UUID
   as the webhook payload's `reservationId`. Record the Azure job separately.
   A lost or unclear response requires a lookup, not another dispatch.
4. Verify the exact run claimed its permit, committed a new certificate and
   template-activation receipt for the same fingerprint, and released its
   lease. Verify the authenticated add-in receives a fresh map. Do not send
   mail as a test. A consumed or expired permit cannot admit another day run.
