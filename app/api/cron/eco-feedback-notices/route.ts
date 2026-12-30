import { getVercelOidcToken } from "@vercel/oidc"
import { getEmailNoticeConfigStatus, sendNoticeEmail } from "@/lib/emailNotice"
import { deliverEcoFeedback } from "@/lib/ecoFeedbackNotices"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 60

export const POST = GET

export function GET(request: Request) {
  return deliverEcoFeedback(request, {
    env: process.env,
    config: getEmailNoticeConfigStatus,
    token: (audience) => getVercelOidcToken({ audience }),
    send: sendNoticeEmail,
    fetch,
  })
}
