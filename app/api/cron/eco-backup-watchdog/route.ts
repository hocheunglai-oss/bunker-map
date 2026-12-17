import { getVercelOidcToken } from "@vercel/oidc"
import { fcunoConnectionPolicy as policy } from "@/config/fcunoConnections"
import { reportEcoMonitor } from "@/lib/ecoMonitorReport"
import { sendNoticeEmail, verifyNoticeTransport } from "@/lib/emailNotice"
import { createHealthAlertStore } from "@/lib/systemHealthAlertStore"
import { readEcoBackupObservation } from "@/lib/ecoBackupWatchdog"
import { handleEcoBackupWatchdog } from "@/lib/ecoBackupWatchdogDelivery"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 75

export async function GET(request: Request) {
  const response = await handleEcoBackupWatchdog(request, {
    environment: process.env.VERCEL_ENV,
    enabled: process.env.ECO_BACKUP_WATCHDOG_ENABLED,
    cronSecret: process.env.CRON_SECRET,
    recipient: process.env.ECO_BACKUP_ALERT_RECIPIENT,
    read: readEcoBackupObservation,
    store: createHealthAlertStore,
    send: sendNoticeEmail,
  })
  if (response.status !== 401 && process.env.VERCEL_ENV === "production" &&
      process.env.VERCEL_PROJECT_ID === policy.vercel.projectId &&
      (!process.env.VERCEL_ORG_ID || process.env.VERCEL_ORG_ID === policy.vercel.teamId)) {
    try {
      await reportEcoMonitor(response, {
        fetch, verify: verifyNoticeTransport, token: audience => getVercelOidcToken({ audience }),
      })
    } catch {
      // A reporting failure must never suppress or duplicate an actual outage notice.
      console.warn("ECO monitor receipt unavailable")
    }
  }
  return response
}
