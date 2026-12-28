import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"

import nodemailer from "nodemailer"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * Mail options passed to nodemailer (headers, list, replyTo, cc, bcc, text, from, priority), mailer.send()'s info,
 * and header injection: a CR / LF in any header value never adds a header. Checked on the raw message (nodemailer's
 * stream transport).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let Mail: Any
let mailer: Any

before(async () => {
  leave = enterTmpProject()
  ;({ Mail } = await import("../src/mailer/Mail.ts"))
  ;({ mailer } = await import("../src/mailer/index.ts"))
  mailer.transporter = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" })
})

after(() => leave?.())

/** The raw message's header block, unfolded */
const headersOf = (raw: string) => raw.split("\n\n")[0].replace(/\n[ \t]+/g, " ")
const headerLines = (raw: string) => headersOf(raw).split("\n")

describe("Mail options", () => {
  it("headers, list (one-click unsubscribe), replyTo, cc, bcc, text, priority; send() answers the info", async () => {
    const mail = new Mail("ada@example.com", "Your digest", "<p>Hi</p>", [], {
      headers: { "X-Campaign": "digest-12" },
      list: { unsubscribe: { url: "https://example.com/u/abc", comment: "Unsubscribe" } },
      replyTo: "support@example.com",
      cc: ["grace@example.com"],
      bcc: "audit@example.com",
      text: "Hi",
      priority: "low"
    })
    mail.headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    const info = await mailer.send(mail)
    const raw = info.message.toString()
    const headers = headersOf(raw)
    assert.match(headers, /^X-Campaign: digest-12$/m)
    assert.match(headers, /^List-Unsubscribe: <https:\/\/example\.com\/u\/abc> \(Unsubscribe\)$/m)
    assert.match(headers, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m)
    assert.match(headers, /^Reply-To: support@example\.com$/m)
    assert.match(headers, /^Cc: grace@example\.com$/m)
    assert.match(headers, /^X-Priority: 5/m)
    assert.match(raw, /Content-Type: text\/plain/) // the text part
    assert.ok(info.messageId)
    assert.deepStrictEqual(info.envelope.to.sort(), ["ada@example.com", "audit@example.com", "grace@example.com"])
  })

  it("to accepts a list; the old 4-argument form is unchanged", async () => {
    const info = await mailer.send(new Mail(["a@example.com", "b@example.com"], "Hi", "<p>x</p>", []))
    assert.match(headersOf(info.message.toString()), /^To: a@example\.com, b@example\.com$/m)
    const old = await mailer.send(new Mail("c@example.com", "Hi", "<p>x</p>", [{ filename: "a.txt", content: Buffer.from("a") }]))
    assert.match(old.message.toString(), /filename=a\.txt/)
  })
})

describe("header injection: a CR / LF never adds a header", () => {
  const injected = "x\r\nBcc: victim@example.com\r\nX-Injected: yes"
  const cases: [string, Any][] = [
    ["subject", { subject: injected }],
    ["replyTo", { options: { replyTo: `support@example.com${injected}` } }],
    ["from", { options: { from: `"Shop" <shop@example.com>${injected}` } }],
    ["a custom header value", { options: { headers: { "X-Campaign": injected } } }],
    ["a list value", { options: { list: { unsubscribe: `https://example.com/u${injected}` } } }]
  ]
  for (const [label, spec] of cases) {
    it(label, async () => {
      const mail = new Mail("ada@example.com", spec.subject ?? "Subject", "<p>x</p>", [], spec.options)
      const info = await mailer.send(mail)
      const lines = headerLines(info.message.toString())
      assert.ok(!lines.some((l) => /^Bcc:/i.test(l)), lines.join("\n"))
      assert.ok(!lines.some((l) => /^X-Injected:/i.test(l)), lines.join("\n"))
      assert.ok(!info.envelope.to.includes("victim@example.com"), JSON.stringify(info.envelope))
    })
  }

  it("a header name that isn't a token is refused", () => {
    assert.throws(() => new Mail("a@example.com", "s", "h", [], { headers: { "X-Bad\r\nBcc": "v" } }), /header name/i)
    assert.throws(() => new Mail("a@example.com", "s", "h", [], { headers: { "Bad Name": "v" } }), /header name/i)
  })
})
