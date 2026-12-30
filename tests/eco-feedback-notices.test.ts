import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import test from "node:test"
import { fcunoConnectionPolicy as policy } from "../config/fcunoConnections"
import { generateKeyPair, SignJWT } from "jose"
import { deliverEcoFeedback, verifyEcoWake } from "../lib/ecoFeedbackNotices"

const path = "/api/cron/eco-feedback-notices"
const target = policy.ecosystem.productionOrigin + policy.ecosystem.feedbackDeliveryPath
const job = { id: randomUUID(), claim: randomUUID(), title: "A & B", resolution: "Fixed\n<img src=x>", recipient: "trader@example.com" }
const secret = randomUUID()
const request = (suffix = "", password: string = secret) => new Request("https://example.test" + path + suffix, { headers: { Authorization: "Bearer " + password } })
function fixture(value: unknown = job) {
  const calls: unknown[] = []
  const messages: unknown[] = []
  const deps: Parameters<typeof deliverEcoFeedback>[1] = {
    env: { NODE_ENV: "test", CRON_SECRET: secret, VERCEL_ENV: "production", VERCEL_PROJECT_ID: policy.vercel.projectId, VERCEL_ORG_ID: policy.vercel.teamId },
    config: () => ({ from: "FC Uno <info@cosulich.com.hk>", host: "example.test", port: 587, user: "sender", missing: [] }),
    token: async audience => { assert.equal(audience, target); return "scoped" },
    async fetch(url, init) {
      assert.equal(url, target)
      assert.equal(init?.redirect, "error")
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer scoped")
      assert.equal(new Headers(init?.headers).get("X-ECO-Dispatch-Alerts"), "1")
      assert.equal(new Headers(init?.headers).get("X-ECO-Delivery-Issues"), "1")
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      return Response.json(body.action === "claim" || body.action === "claim-health" ? { job: value } : {})
    },
    async send(message) { messages.push(message); return { accepted: [job.recipient], rejected: [] } },
  }
  return { calls, messages, deps }
}

test("only the production cron may collect notices and the request cannot specify recipients", async () => {
  const cron = JSON.parse(readFileSync("vercel.json", "utf8")).crons.filter((item: {path:string}) => item.path === path)
  assert.deepEqual(cron, [{ path, schedule: "* * * * *" }])
  const { deps, calls, messages } = fixture()
  assert.equal((await deliverEcoFeedback(request("", "wrong"), deps)).status, 401)
  assert.equal((await deliverEcoFeedback(request("?to=user"), deps)).status, 400)
  for (const [key, value] of [["VERCEL_ENV", "preview"], ["VERCEL_PROJECT_ID","other"], ["VERCEL_ORG_ID","other"]]) {
    assert.equal((await deliverEcoFeedback(request(), { ...deps, env: { ...deps.env, [key]: value } })).status, 403)
  }
  const wrong = { ...deps.config(), from: "other@example.com" }
  assert.equal((await deliverEcoFeedback(request(), { ...deps, config: () => wrong })).status, 503)
  assert.deepEqual([calls, messages], [[], []])
})

test("no mail for an empty queue, invalid jobs or multiple recipients", async () => {
  for (const item of [null, {}, { ...job, recipient: "a@example.com,b@example.com" }, { ...job, recipient: "a@example.com\r\nbcc:other@example.com" }]) {
    const { deps, messages } = fixture(item)
    assert.equal((await deliverEcoFeedback(request(), deps)).status, item === null ? 204 : 502)
    assert.equal(messages.length, 0)
  }
})

test("only the submitter receives the escaped title and resolution, never the claim or raw feedback", async () => {
  const { deps, calls, messages } = fixture()
  const result = await deliverEcoFeedback(request(), deps)
  assert.equal(result.status, 200)
  assert.equal(await result.text(), "")
  assert.equal(messages.length, 1)
  const mail = messages[0] as Parameters<typeof deps.send>[0]
  assert.deepEqual(mail.to, [job.recipient])
  assert.equal(mail.subject, "ECO FEEDBACK RESOLVED")
  assert.match(mail.html, /A &amp; B/)
  assert.match(mail.html, /Fixed<br>&lt;img src=x&gt;/)
  assert.doesNotMatch(mail.html, /<img/)
  assert.match(mail.html, /href="https:\/\/eco\.fcuno\.com\/"/)
  assert.match(mail.text ?? "", /A & B[\s\S]*Fixed\n<img src=x>/)
  for (const body of [mail.html, mail.text ?? ""]) {
    assert.match(body, /Thank you/)
    assert.match(body, /resolved/i)
    assert.match(body, /Resolution/)
    assert.match(body, /My Feedback/)
    assert.match(body, /The ECO team/)
    for (const internal of [job.id, job.claim, job.recipient]) assert.ok(!body.includes(internal))
  }
  assert.deepEqual(calls, [{ action: "claim" }, { action: "finish", id: job.id, claim: job.claim, outcome: "accepted" }])
})

test("retry only definite temporary failures and never resend on an uncertain submission or lost receipt", async () => {
  for (const [error, expected] of [[{ responseCode: 451 }, "retry"], [{ responseCode: 550 }, "failed"],
    [{ command: "CONN" }, "retry"], [{ command: "DATA", code: "ETIMEDOUT" }, "unconfirmed"]] as const) {
    const { deps, calls } = fixture()
    deps.send = async () => { throw error }
    assert.equal((await deliverEcoFeedback(request(), deps)).status, 502)
    assert.deepEqual(calls[1], { action: "finish", id: job.id, claim: job.claim, outcome: expected })
  }
  const { deps, messages } = fixture()
  let calls = 0
  deps.fetch = async () => { if (++calls === 1) return Response.json({ job }); throw Error("lost receipt") }
  assert.equal((await deliverEcoFeedback(request(), deps)).status, 503)
  assert.equal(messages.length, 1)
})

test("profile notices show both values and a pinned review link, without the worker claim", async () => {
  const profile = { id: job.id, claim: job.claim, recipient: job.recipient, kind: "profile", field: "Name",
    member: "Example & Co", before: "Old <name>", after: "New & better" }
  const { deps, messages } = fixture(profile)
  assert.equal((await deliverEcoFeedback(request(), deps)).status, 200)
  const message = messages[0] as Parameters<typeof deps.send>[0]
  assert.match(message.html, /Old &lt;name&gt;/)
  assert.match(message.html, /New &amp; better/)
  for (const part of [message.text!, message.html]) {
    assert.ok(part.includes(policy.ecosystem.productionOrigin + "/#/settings/requests/" + job.id))
    assert.ok(!part.includes(job.claim))
    assert.doesNotMatch(part, /feedback resolved/i)
  }
  const invalid = fixture({ ...profile, field: "Admin" })
  assert.equal((await deliverEcoFeedback(request(), invalid.deps)).status, 502)
  assert.equal(invalid.messages.length, 0)
})

test("independent monitor validates signed-out access and distinguishes transport readiness from delivery", async () => {
  const { reportEcoMonitor } = await import("../lib/ecoMonitorReport")
  for (const status of ["accepted", "ready", "unavailable"]) {
    await reportEcoMonitor(Response.json({ verified: true, sent: status === "accepted" }), {
      token: async audience => { assert.equal(audience, target); return "scoped" },
      verify: async () => { if (status === "unavailable") throw Error("mail") },
      fetch: async (url, init) => {
        assert.equal(init?.redirect, "error")
        if (url === target) {
          assert.deepEqual(JSON.parse(String(init.body)), { action: "monitor", home: true, session: false, status })
          assert.equal(new Headers(init.headers).get("authorization"), "Bearer scoped")
          return Response.json({})
        }
        assert.equal(init.headers, undefined)
        if (String(url).endsWith("/session")) return Response.json({ user: null }, { status: 401 })
        return new Response('<div id="root">', { headers: { "Content-Type": "text/html" } })
      },
    })
  }
})

test("dispatcher failures have a distinct subject and escaped trader name", async () => {
  const alert = { ...job, kind: "dispatch", member: "Trader <A>", reference: "ECO-00001234" }
  const { deps, messages } = fixture(alert)
  assert.equal((await deliverEcoFeedback(request(), deps)).status, 200)
  const mail = messages[0] as Parameters<typeof deps.send>[0]
  assert.match(mail.subject, /DELIVERY ALERT · ECO-00001234/)
  assert.match(mail.html!, /Trader &lt;A&gt;/)
  assert.ok(!JSON.stringify(mail).includes(job.claim))
  const invalid = fixture({ ...alert, reference: "other" })
  assert.equal((await deliverEcoFeedback(request(), invalid.deps)).status, 502)
  assert.equal(invalid.messages.length, 0)
})

test("dispatcher alerts use only the pinned WhatsApp utility template and report both outcomes independently", async () => {
  const value = { ...job, kind: "dispatch", member: "Trader", automatic: true, reference: "ECO-00001234", phone: "+12025550100" }
  for (const result of ["accepted", "failed", "unconfirmed"]) {
    const { deps, calls, messages } = fixture(value)
    const post = deps.fetch
    Object.assign(deps.env, { WHATSAPP_GRAPH_API_VERSION: "v26.0", WHATSAPP_PHONE_NUMBER_ID: "1167117349823397", WHATSAPP_ACCESS_TOKEN: "fixture" })
    let requests = 0
    deps.fetch = async (url, init) => {
      if (url === target) return post(url, init)
      requests++
      assert.equal(url, "https://graph.facebook.com/v26.0/1167117349823397/messages")
      assert.deepEqual(JSON.parse(String(init?.body)), { messaging_product: "whatsapp", to: "12025550100", type: "template",
        template: { name: "eco_dispatcher_alert", language: { code: "en" } } })
      if (result === "unconfirmed") throw Error("connection lost")
      return result === "failed" ? new Response(null, { status: 400 }) : Response.json({ messages: [{ id: "wamid.test" }] })
    }
    assert.equal((await deliverEcoFeedback(request(), deps)).status, 200)
    assert.equal(requests, 1)
    assert.equal(messages.length, 1)
    assert.match(JSON.stringify(messages), /dispatcher is unavailable/)
    assert.deepEqual(calls[1], { action: "finish", id: job.id, claim: job.claim, outcome: "accepted", whatsapp: result })
  }
  const invalid = fixture({ ...value, phone: "not a phone" })
  assert.equal((await deliverEcoFeedback(request(), invalid.deps)).status, 502)
})

test("only the production ECO project can wake the health worker without a payload", async () => {
  const url = policy.vercel.productionOrigins[0] + path
  const { privateKey, publicKey } = await generateKeyPair("RS256")
  const sign = (id: string) => new SignJWT({ project_id: id, owner_id: policy.vercel.teamId, environment: "production" })
    .setProtectedHeader({ alg: "RS256" }).setAudience(url).setIssuedAt().setExpirationTime("1m")
    .setSubject("owner:" + policy.vercel.team + ":project:" + policy.ecosystem.project + ":environment:production")
    .setIssuer("https://oidc.vercel.com/" + policy.vercel.team).sign(privateKey)
  const wake = (token: string, body?: string) => new Request(url, { method: "POST", body, headers: { Authorization: "Bearer " + token } })
  const { deps, calls, messages } = fixture({ ...job, kind: "dispatcher", reason: "screen", phone: "+12025550100" })
  deps.verifyWake = token => verifyEcoWake(token, async () => publicKey)
  const token = await sign(policy.ecosystem.projectId)
  assert.equal((await deliverEcoFeedback(wake(await sign("other")), deps)).status, 401)
  assert.equal((await deliverEcoFeedback(wake(token, "recipient"), deps)).status, 400)
  assert.deepEqual(calls, [])
  Object.assign(deps.env, { WHATSAPP_GRAPH_API_VERSION: "v26.0", WHATSAPP_PHONE_NUMBER_ID: "1167117349823397", WHATSAPP_ACCESS_TOKEN: "fixture" })
  const post = deps.fetch
  let sent = 0
  deps.fetch = async (url, init) => {
    if (url === target) return post(url, init)
    const body = JSON.parse(String(init?.body))
    assert.equal(body.template.name, "eco_dispatcher_alert")
    assert.equal(body.to, "12025550100")
    sent++
    return Response.json({ messages: [{ id: "wamid.example" }] })
  }
  assert.equal((await deliverEcoFeedback(wake(token), deps)).status, 200)
  assert.deepEqual(calls, [{ action: "claim-health" }, { action: "finish-health", id: job.id, claim: job.claim, outcome: "accepted", whatsapp: "accepted" }])
  assert.equal(sent, 1)
  assert.equal(messages.length, 1)
  assert.match(JSON.stringify(messages), /WhatsApp Web screen/)
})

test("an authorised wake can arrive as an empty stream without a content length", async () => {
  const url = policy.vercel.productionOrigins[0] + policy.ecosystem.feedbackWakePath
  for (const framing of ["none", "zero", "chunked"]) {
    for (const content of ["", "payload"]) {
      const { deps, calls, messages } = fixture(null)
      deps.verifyWake = async () => {}
      const headers = new Headers({ Authorization: "Bearer fixture" })
      if (framing === "zero") headers.set("content-length", "0")
      if (framing === "chunked") headers.set("transfer-encoding", "chunked")
      const req = new Request(url, { method: "POST", body: content, headers })
      assert.ok(req.body)
      assert.equal((await deliverEcoFeedback(req, deps)).status, content ? 400 : 204, framing)
      assert.deepEqual(calls, content ? [] : [{ action: "claim-health" }])
      assert.deepEqual(messages, [])
    }
  }
})

test("renewal reminders are email only and unknown incidents fail closed", async () => {
  for (const reason of ["renew14", "renew1", "offline", "other"]) {
    const { deps, calls, messages } = fixture({ ...job, kind: "dispatcher", reason })
    assert.equal((await deliverEcoFeedback(request(), deps)).status, reason === "other" ? 502 : 200)
    if (reason === "other") assert.deepEqual(messages, [])
    else {
      assert.match(JSON.stringify(messages), reason === "offline" ? /stopped receiving/ : /expires within/)
      assert.deepEqual(calls[1], { action: "finish-health", id: job.id, claim: job.claim, outcome: "accepted" })
    }
  }
})

test("a missing receipt and an ambiguous group have distinct, reference-only alerts", async () => {
  for (const reason of ["receipt", "duplicate"]) {
    for (const reference of ["ECO-00000001", undefined, "ECO-00000001<script>"]) {
      const { deps, messages, calls } = fixture({ ...job, kind: "dispatcher", reason, reference })
      const valid = reference === "ECO-00000001"
      assert.equal((await deliverEcoFeedback(request(), deps)).status, valid ? 200 : 502)
      if (!valid) { assert.deepEqual(messages, []); continue }
      assert.match(JSON.stringify(messages), /ECO-00000001/)
      assert.match(JSON.stringify(messages), reason === "receipt" ? /60 seconds/ : /same name/)
      assert.doesNotMatch(JSON.stringify(messages), /after a retry|stopped receiving updates/)
      assert.deepEqual(calls[1], { action: "finish-health", id: job.id, claim: job.claim, outcome: "accepted" })
    }
  }
})
