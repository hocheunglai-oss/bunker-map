import "server-only"
import { fcunoConnectionPolicy as policy } from "@/config/fcunoConnections"

const origin = policy.ecosystem.productionOrigin
const target = origin + policy.ecosystem.feedbackDeliveryPath

// Check the public app without credentials. Only the separate evidence POST is signed.
export async function reportEcoMonitor(watchdog: Response, deps: {
  fetch: typeof fetch
  token: (audience: string) => Promise<string>
  verify: () => Promise<void>
}) {
  const probe = async (path: string, accept: (response: Response) => Promise<boolean>) => {
    try {
      return await accept(await deps.fetch(origin + path, {
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
      }))
    } catch { return false }
  }
  const [home, session, mail] = await Promise.all([
    probe("/", async r => r.status === 200 && !!r.headers.get("content-type")?.includes("text/html") &&
      (await r.text()).includes('id="root"')),
    probe("/api/access/session", async r => r.status === 401 && !!r.headers.get("cache-control")?.includes("no-store") &&
      (await r.json()).user === null),
    deps.verify().then(() => true, () => false),
  ])
  const result = await watchdog.clone().json().catch(() => null)
  const status = watchdog.ok && result?.verified === true && mail
    ? result.sent === true ? "accepted" : "ready"
    : "unavailable"
  const response = await deps.fetch(target, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + await deps.token(target), "Content-Type": "application/json" },
    body: JSON.stringify({ action: "monitor", home, session, status }),
  })
  if (response.status !== 200) throw new Error("Monitor receipt unavailable")
}
