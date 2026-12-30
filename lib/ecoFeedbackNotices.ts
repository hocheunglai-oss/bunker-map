import "server-only"
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose"
import { timingSafeEqual } from "node:crypto"
import { fcunoConnectionPolicy as policy } from "@/config/fcunoConnections"
import type { getEmailNoticeConfigStatus, sendNoticeEmail } from "@/lib/emailNotice"

const target = policy.ecosystem.productionOrigin + policy.ecosystem.feedbackDeliveryPath
const issuer = "https://oidc.vercel.com/" + policy.vercel.team
const audience = policy.vercel.productionOrigins[0] + policy.ecosystem.feedbackWakePath
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), { timeoutDuration: 5000 })

// ECO can only wake the worker. Always pull the incident and owner from the signed return channel.
export async function verifyEcoWake(token: string, getKey: JWTVerifyGetKey = keys) {
  const { payload } = await jwtVerify(token, getKey, {
    issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "iat"], maxTokenAge: "2h",
    subject: "owner:" + policy.vercel.team + ":project:" + policy.ecosystem.project + ":environment:production",
  })
  if (payload.owner_id !== policy.vercel.teamId || payload.project_id !== policy.ecosystem.projectId ||
      payload.environment !== "production" || payload.aud !== audience) throw Error("Unexpected ECO worker")
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
type Job = { id: string; claim: string; recipient: string } & (
  | { kind?: "feedback"; title: string; resolution: string }
  | { kind: "dispatcher"; phone?: string; reason: "screen" | "offline" | "renew14" | "renew1" }
  | { kind: "dispatcher"; phone?: string; reason: "receipt" | "duplicate"; reference: string }
  | { kind: "dispatch"; phone?: string; automatic?: boolean; member: string; reference: string }
  | { kind: "profile"; member: string; field: string; before: string; after: string }
)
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
  verifyWake?: typeof verifyEcoWake
}

function isJob(value: unknown): value is Job {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const job = value as Job
  return typeof job.id === "string" && uuid.test(job.id) && typeof job.claim === "string" && uuid.test(job.claim) &&
    (job.kind === "dispatcher"
      ? (job.reason === "receipt" || job.reason === "duplicate")
        ? typeof job.reference === "string" && /^ECO-\d{8,20}$/.test(job.reference) &&
          (job.phone === undefined || (typeof job.phone === "string" && /^\+[1-9]\d{7,14}$/.test(job.phone)))
        : (job.reason === "screen" || job.reason === "offline")
        ? job.phone === undefined || (typeof job.phone === "string" && /^\+[1-9]\d{7,14}$/.test(job.phone))
        : (job.reason === "renew14" || job.reason === "renew1") && job.phone === undefined
      : job.kind === "dispatch"
      ? (job.phone === undefined || (typeof job.phone === "string" && /^\+[1-9]\d{7,14}$/.test(job.phone))) &&
        (job.automatic === undefined || typeof job.automatic === "boolean") &&
        typeof job.reference === "string" && /^ECO-\d{8,20}$/.test(job.reference) &&
        typeof job.member === "string" && Boolean(job.member.trim()) && job.member.length <= 256 && !/[\r\n]/.test(job.member)
      : job.kind === "profile"
      ? ["Name", "Office", "Email", "WhatsApp phone", "SPC WhatsApp group"].includes(job.field) &&
        [job.member, job.before, job.after].every(item => typeof item === "string" && item.length <= 256 && !/[\r\n]/.test(item)) &&
        Boolean(job.member.trim() && job.after.trim()) && job.before !== job.after
      : (job.kind === undefined || job.kind === "feedback") &&
        typeof job.title === "string" && Boolean(job.title.trim()) && job.title.length <= 160 &&
        typeof job.resolution === "string" && Boolean(job.resolution.trim()) && job.resolution.length <= 2000) &&
    typeof job.recipient === "string" && job.recipient.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(job.recipient)
}

function asText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r\n?|\n/g, "<br>")
}

// Use the existing FCUNO transport. Never let the caller choose the sender,
// template or message content. Uncertain POSTs must not be sent twice.
async function sendDispatchAlert(phone: string, { env, fetch }: Dependencies): Promise<Exclude<Outcome, "retry">> {
  const version = env.WHATSAPP_GRAPH_API_VERSION
  const sender = env.WHATSAPP_PHONE_NUMBER_ID
  if (!version || !/^v[0-9]+\.[0-9]+$/.test(version) || sender !== "1167117349823397" ||
      !env.WHATSAPP_ACCESS_TOKEN) return "failed"
  try {
    const res = await fetch(`https://graph.facebook.com/${version}/${sender}/messages`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Bearer " + env.WHATSAPP_ACCESS_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: phone.slice(1), type: "template",
        template: { name: "eco_dispatcher_alert", language: { code: "en" } },
      }),
    })
    if (!res.ok) return res.status >= 500 ? "unconfirmed" : "failed"
    const id = (await res.json())?.messages?.[0]?.id
    return typeof id === "string" && id.startsWith("wamid.") ? "accepted" : "unconfirmed"
  } catch { return "unconfirmed" }
}

function notice(job: Job) {
    const url = policy.ecosystem.productionOrigin + "/"
    if (job.kind === "dispatcher") {
      const renewal = job.reason === "renew14" || job.reason === "renew1"
      const summary = renewal
        ? "The Singapore Dispatcher connection expires within " + (job.reason === "renew14" ? "14 days." : "24 hours.")
        : job.reason === "receipt" ? "ECO could not confirm a WhatsApp tick for " + job.reference + " within 60 seconds."
        : job.reason === "duplicate" ? "Dispatcher stopped " + job.reference + " before sending because several groups have the same name."
        : job.reason === "screen" ? "Dispatcher cannot use the current WhatsApp Web screen."
        : "ECO has stopped receiving updates from the Singapore Dispatcher."
      const action = renewal ? "Reconnect the dedicated computer in ECO before the connection expires."
        : "Check WhatsApp Web on the Dispatcher computer. Check the group before resending any enquiry."
      return {
        to: [job.recipient],
        subject: renewal ? "ECO DISPATCHER · RENEW CONNECTION" : "ECO DISPATCHER · CHECK WHATSAPP WEB",
        text: [summary, action, url].join("\n\n"),
        html: "<p>" + summary + "</p><p>" + action + '</p><p><a href="' + url + '">Open ECO</a></p>',
      }
    }
    if (job.kind === "dispatch") {
      const summary = job.automatic
        ? "The Singapore dispatcher is unavailable. ECO stopped " + job.reference + " for " + job.member + " before sending."
        : job.member + " reported a WhatsApp delivery problem for " + job.reference + " after a retry."
      const action = "Check the Singapore dispatcher and WhatsApp Web. Verify the group chat before resending."
      return {
        to: [job.recipient],
        subject: "ECO WHATSAPP DELIVERY ALERT · " + job.reference,
        text: [summary, action, url].join("\n\n"),
        html: "<p>" + asText(summary) + "</p><p>" + action + '</p><p><a href="' + url + '">Open ECO</a></p>',
      }
    }
    if (job.kind === "profile") {
      const link = url + "#/settings/requests/" + job.id
      const from = job.before || "—"
      return {
        to: [job.recipient],
        subject: "ECO PERSONAL DETAILS CHANGE REQUEST",
        text: [job.member, job.field, "From: " + from, "To: " + job.after, "", "Review in ECO", link].join("\n"),
        html: '<div style="max-width:560px;font:15px/1.5 Arial,sans-serif;overflow-wrap:anywhere">' +
          "<p><strong>" + asText(job.member) + "</strong> requested a change to " + asText(job.field) + ".</p>" +
          '<table cellpadding="6" style="font:inherit;text-align:left"><tr><th scope="row">From</th><td>' +
          asText(from) + '</td></tr><tr><th scope="row">To</th><td><strong>' + asText(job.after) +
          '</strong></td></tr></table><p><a href="' + link + '">Review in ECO</a></p></div>',
      }
    }
    const greeting = "Hello,"
    const status = "Thank you for your feedback. We’ve marked the following submission as resolved."
    const next = (link: string) => "You can review your original submission in " + link +
      " under Feedback for Ecosystem → My Feedback."
    const signOff = "Kind regards,\nThe ECO team"
    return {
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
    }
}

async function sendNotice(job: Job, send: Dependencies["send"]): Promise<Outcome> {
  try {
    const result = await send(notice(job))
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
  const wake = request.method === "POST"
  if (wake) {
    if (new URL(request.url).origin + new URL(request.url).pathname !== audience || request.headers.has("cookie") ||
        request.headers.has("sec-fetch-site") || auth.length > 16384 || !auth.toString().startsWith("Bearer ")) return reply(401)
    try { await (deps.verifyWake ?? verifyEcoWake)(auth.toString().slice(7)) } catch { return reply(401) }
  } else if (!env.CRON_SECRET || auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(401)
  if (env.VERCEL_ENV !== "production" || env.VERCEL_PROJECT_ID !== policy.vercel.projectId ||
      (env.VERCEL_ORG_ID && env.VERCEL_ORG_ID !== policy.vercel.teamId)) return reply(403)
  if ((!wake && request.method !== "GET") || new URL(request.url).search || request.headers.has("origin") ||
      (request.body && !wake) || (wake && (request.headers.get("content-length") ?? "0") !== "0")) return reply(400)
  // Next can expose an empty POST as a stream with no Content-Length.
  // Verify the bytes after authenticating the caller, even for a declared zero.
  if (wake && request.body) {
    try {
      if ((await request.arrayBuffer()).byteLength) return reply(400)
    } catch { return reply(400) }
  }
  const config = deps.config()
  if (config.missing.length || !/^(?:[^<>]*<info@cosulich\.com\.hk>|info@cosulich\.com\.hk)$/i.test(config.from)) return reply(503)
  try {
    const token = await deps.token(target)
    const post = (body: Record<string, string>) => deps.fetch(target, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "X-ECO-Notice-Version": "2", "X-ECO-Dispatch-Alerts": "1", "X-ECO-Dispatch-WhatsApp": "1", "X-ECO-Dispatcher-Health": "1", "X-ECO-Delivery-Issues": "1" },
      body: JSON.stringify(body),
    })
    const response = await post({ action: wake ? "claim-health" : "claim" })
    if (response.status !== 200) return reply(502)
    const { job } = await response.json()
    if (job === null) return reply(204)
    if (!isJob(job) || (wake && job.kind !== "dispatcher")) return reply(502)
    const [outcome, whatsapp] = await Promise.all([
      sendNotice(job, deps.send),
      (job.kind === "dispatch" || job.kind === "dispatcher") && job.phone ? sendDispatchAlert(job.phone, deps) : undefined,
    ])
    const receipt = await post({ action: job.kind === "dispatcher" ? "finish-health" : "finish", id: job.id, claim: job.claim, outcome, ...(whatsapp ? { whatsapp } : {}) })
    return reply(receipt.status === 200 && outcome === "accepted" && (job.kind !== "dispatcher" || !whatsapp || whatsapp === "accepted") ? 200 : 502)
  } catch {
    return reply(503)
  }
}
