import "server-only"
import { timingSafeEqual } from "node:crypto"
import { fcunoConnectionPolicy as policy } from "@/config/fcunoConnections"
import type { getEmailNoticeConfigStatus, sendNoticeEmail } from "@/lib/emailNotice"

const target = policy.ecosystem.productionOrigin + policy.ecosystem.feedbackDeliveryPath
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
type Job = { id: string; claim: string; title: string; resolution: string; recipient: string }
type Outcome = "accepted" | "retry" | "failed" | "unconfirmed"
type Dependencies = {
  env: NodeJS.ProcessEnv
  config: typeof getEmailNoticeConfigStatus
  token: (audience: string) => Promise<string>
  send: (input: Parameters<typeof sendNoticeEmail>[0]) => Promise<{
    accepted: Array<string | { address: string }>
    rejected: Array<string | { address: string }>
  }>
  fetch: typeof fetch
}

function isJob(value: unknown): value is Job {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const job = value as Job
  return typeof job.id === "string" && uuid.test(job.id) && typeof job.claim === "string" && uuid.test(job.claim) &&
    typeof job.title === "string" && Boolean(job.title.trim()) && job.title.length <= 160 &&
    typeof job.resolution === "string" && Boolean(job.resolution.trim()) && job.resolution.length <= 2000 &&
    typeof job.recipient === "string" && job.recipient.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(job.recipient)
}

function asText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r\n?|\n/g, "<br>")
}

async function sendResolution(job: Job, send: Dependencies["send"]): Promise<Outcome> {
  try {
    const greeting = "Hello,"
    const status = "Thank you for your feedback. We’ve marked the following submission as resolved."
    const next = (link: string) => "You can review your original submission in " + link +
      " under Feedback for Ecosystem → My Feedback."
    const signOff = "Kind regards,\nThe ECO team"
    const url = policy.ecosystem.productionOrigin + "/"
    const result = await send({
      to: [job.recipient],
      subject: "ECO FEEDBACK RESOLVED",
      text: [greeting, status, job.title, "Resolution\n" + job.resolution, next("ECO"), url, signOff].join("\n\n"),
      html: [
        '<div style="max-width:560px;font:15px/1.5 Arial,sans-serif;overflow-wrap:anywhere">',
        "<p>" + greeting + "</p><p>" + status + "</p>",
        '<p style="font-size:18px"><strong>' + asText(job.title) + "</strong></p>",
        '<p style="border-left:3px solid #308273;padding-left:14px"><strong>Resolution</strong><br>' +
          asText(job.resolution) + "</p>",
        "<p>" + next('<a href="' + url + '">ECO</a>') + "</p>",
        "<p>" + asText(signOff) + "</p></div>",
      ].join(""),
    })
    const accepted = result.accepted.some(item =>
      (typeof item === "string" ? item : item.address).toLowerCase() === job.recipient.toLowerCase())
    return accepted && !result.rejected.length ? "accepted" : "unconfirmed"
  } catch (error) {
    // An explicit SMTP rejection or failure before submission is safe to retry.
    // A lost response after DATA is ambiguous and must never cause a duplicate.
    const { responseCode, code, command } = (error ?? {}) as { responseCode?: number; code?: string; command?: string }
    if (responseCode && responseCode >= 400 && responseCode < 500) return "retry"
    if (responseCode && responseCode >= 500 && responseCode < 600) return "failed"
    return code === "EDNS" || command === "CONN" ? "retry" : "unconfirmed"
  }
}

// Pull only. The caller cannot provide an address, content or a delivery outcome.
export async function deliverEcoFeedback(request: Request, deps: Dependencies) {
  const { env } = deps
  const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "private, no-store" } })
  const auth = Buffer.from(request.headers.get("authorization") ?? "")
  const expected = Buffer.from("Bearer " + env.CRON_SECRET)
  if (!env.CRON_SECRET || auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(401)
  if (env.VERCEL_ENV !== "production" || env.VERCEL_PROJECT_ID !== policy.vercel.projectId ||
      (env.VERCEL_ORG_ID && env.VERCEL_ORG_ID !== policy.vercel.teamId)) return reply(403)
  if (request.method !== "GET" || new URL(request.url).search || request.body || request.headers.has("origin")) return reply(400)
  const config = deps.config()
  if (config.missing.length || !/^(?:[^<>]*<info@cosulich\.com\.hk>|info@cosulich\.com\.hk)$/i.test(config.from)) return reply(503)
  try {
    const token = await deps.token(target)
    const post = (body: Record<string, string>) => deps.fetch(target, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    const response = await post({ action: "claim" })
    if (response.status !== 200) return reply(502)
    const { job } = await response.json()
    if (job === null) return reply(204)
    if (!isJob(job)) return reply(502)
    const outcome = await sendResolution(job, deps.send)
    const receipt = await post({ action: "finish", id: job.id, claim: job.claim, outcome })
    return reply(receipt.status === 200 && outcome === "accepted" ? 200 : 502)
  } catch {
    return reply(503)
  }
}
