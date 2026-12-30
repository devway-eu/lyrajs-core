import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import http from "node:http"
import { AddressInfo } from "node:net"
import path from "node:path"
import { PassThrough, Readable } from "node:stream"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * Request / response pass: bodies decoded once (rawBody), 413 / 400, urlencoded, XML without DTDs / entities,
 * DELETE bodies, strict routing, send() modes, piped responses, res.stream() / res.sendFile() (ranges, conditional
 * requests, private caching by default).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let createServer: Any
let logs: { level: string; message: string }[] = []
const allLogs: { level: string; message: string }[] = []
const servers: http.Server[] = []
let filesDir = ""

before(async () => {
  leave = enterTmpProject()
  filesDir = path.join(process.cwd(), "files")
  fs.mkdirSync(filesDir)
  fs.writeFileSync(path.join(filesDir, "report.pdf"), Buffer.from("%PDF-1.4 0123456789abcdefghij"))
  fs.writeFileSync(path.join(process.cwd(), "secret.txt"), "outside the root")
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    ;(logger as Any)[level] = (message: string) => {
      logs.push({ level, message: String(message) })
      allLogs.push({ level, message: String(message) })
    }
  }
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

beforeEach(() => {
  logs = []
})

const serve = async (setup: (app: Any) => void) => {
  const app = createServer()
  setup(app)
  const server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  return { app, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, port: (server.address() as AddressInfo).port }
}

/** Sends a body in several writes (to split characters across chunks), answers status and parsed JSON */
const sendInChunks = (port: number, urlPath: string, chunks: Buffer[], headers: Record<string, string>) =>
  new Promise<{ status: number; body: Any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, method: "POST", headers }, (res) => {
      const data: Buffer[] = []
      res.on("data", (d) => data.push(d))
      res.on("end", () => {
        const text = Buffer.concat(data).toString("utf8")
        let body: Any = text
        try {
          body = JSON.parse(text)
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, body })
      })
    })
    req.on("error", reject)
    let i = 0
    const next = () => {
      if (i < chunks.length) {
        req.write(chunks[i++])
        setTimeout(next, 15)
      } else req.end()
    }
    next()
  })

const echo = (req: Any, res: Any) =>
  res.status(200).json({ body: req.body, raw: req.rawBody ? Buffer.from(req.rawBody).toString("base64") : null, isBuffer: Buffer.isBuffer(req.rawBody) })

describe("request bodies", () => {
  it("a UTF-8 character split between two chunks is decoded once, intact (F17)", async () => {
    const { port } = await serve((app) => app.post("/echo", echo))
    const bytes = Buffer.from(JSON.stringify({ text: "café — 漢字" }), "utf8")
    const cut = bytes.indexOf(Buffer.from("é")) + 1 // inside é
    const res = await sendInChunks(port, "/echo", [bytes.subarray(0, cut), bytes.subarray(cut)], { "content-type": "application/json" })
    assert.strictEqual(res.body.body.text, "café — 漢字")
  })

  it("req.rawBody is the bytes received, for JSON, text, XML and urlencoded", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    for (const [type, payload] of [
      ["application/json", '{"a":"é"}'],
      ["text/plain", "plain é"],
      ["application/xml", "<a>é</a>"],
      ["application/x-www-form-urlencoded", "a=%C3%A9"]
    ]) {
      const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": type }, body: payload })
      const body = await res.json()
      assert.strictEqual(body.isBuffer, true, type)
      assert.strictEqual(Buffer.from(body.raw, "base64").toString("utf8"), payload, type)
    }
  })

  it("multipart: no rawBody, the request completes, fields in req.multipartData", async () => {
    const { url } = await serve((app) =>
      app.post("/upload", (req: Any, res: Any) => res.status(200).json({ raw: req.rawBody ?? null, fields: req.multipartData?.fields }))
    )
    const form = new FormData()
    form.append("title", "Hello")
    const res = await fetch(`${url}/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(3000) })
    const body = await res.json()
    assert.strictEqual(body.raw, null)
    assert.strictEqual(body.fields.title, "Hello")
  })

  it("a Content-Length over the limit answers 413 before reading", async () => {
    const { url } = await serve((app) => {
      app.setSetting("request max size", "100b")
      app.post("/echo", echo)
    })
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: "x".repeat(500) }) })
    assert.strictEqual(res.status, 413)
  })

  it("a chunked body growing over the limit answers 413", async () => {
    const { port } = await serve((app) => {
      app.setSetting("request max size", "100b")
      app.post("/echo", echo)
    })
    const res = await sendInChunks(port, "/echo", [Buffer.from('{"a":"'), Buffer.from("x".repeat(200)), Buffer.from('"}')], {
      "content-type": "application/json",
      "transfer-encoding": "chunked"
    })
    assert.strictEqual(res.status, 413)
  })

  it("malformed JSON answers 400", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"a": ' })
    assert.strictEqual(res.status, 400)
  })

  it("urlencoded: + is a space, a key without = is an empty string, repeated keys keep the last", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Ada+Lovelace&flag&x=1&x=2" })
    assert.deepStrictEqual((await res.json()).body, { name: "Ada Lovelace", flag: "", x: "2" })
  })

  it("XML: predefined and numeric entities decoded", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/xml" }, body: "<note><t>a &amp; b &lt;c&gt; &#233;&#x263A;</t></note>" })
    assert.deepStrictEqual((await res.json()).body, { note: { t: "a & b <c> é☺" } })
  })

  it("XML: a DTD with entities (billion laughs) is refused with 400, nothing expanded", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const bomb =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">' +
      '<!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">]><lolz>&lol2;</lolz>'
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/xml" }, body: bomb })
    assert.strictEqual(res.status, 400)
  })

  it("XML: an external entity (XXE) is refused with 400", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const xxe = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><foo>&xxe;</foo>'
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/xml" }, body: xxe })
    assert.strictEqual(res.status, 400)
    assert.doesNotMatch(await res.text(), /root:/)
  })

  it("an unknown entity reference is left as text, never resolved", async () => {
    const { url } = await serve((app) => app.post("/echo", echo))
    const res = await fetch(`${url}/echo`, { method: "POST", headers: { "content-type": "application/xml" }, body: "<a>&custom;</a>" })
    assert.deepStrictEqual((await res.json()).body, { a: "&custom;" })
  })

  it("a DELETE body is parsed when there is one (F10); without one, {}", async () => {
    const { url } = await serve((app) => app.delete("/account", (req: Any, res: Any) => res.status(200).json({ body: req.body })))
    const withBody = await fetch(`${url}/account`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "x" }) })
    assert.deepStrictEqual((await withBody.json()).body, { password: "x" })
    const without = await fetch(`${url}/account`, { method: "DELETE" })
    assert.deepStrictEqual((await without.json()).body, {})
  })
})

describe("routing: trailing slashes (F11)", () => {
  it('"strict routing" true (default in 2.6): today\'s exact rule', async () => {
    const { url } = await serve((app) => app.post("/note/", (_req: Any, res: Any) => res.status(201).json({})))
    assert.strictEqual((await fetch(`${url}/note/`, { method: "POST" })).status, 201)
    assert.strictEqual((await fetch(`${url}/note`, { method: "POST" })).status, 404)
  })

  it('"strict routing" false: /note and /note/ match the same route (and params still work)', async () => {
    const { url } = await serve((app) => {
      app.setSetting("strict routing", false)
      app.post("/note/", (_req: Any, res: Any) => res.status(201).json({}))
      app.get("/note/:id", (req: Any, res: Any) => res.status(200).json({ id: req.params.id }))
    })
    assert.strictEqual((await fetch(`${url}/note`, { method: "POST" })).status, 201)
    assert.strictEqual((await fetch(`${url}/note/`, { method: "POST" })).status, 201)
    assert.deepStrictEqual(await (await fetch(`${url}/note/7/`)).json(), { id: "7" })
  })

  it("listen() warns about routes that differ only by a trailing slash (they would collide)", async () => {
    const app = createServer()
    app.get("/books", (_req: Any, res: Any) => res.json({}))
    app.get("/books/", (_req: Any, res: Any) => res.json({}))
    app.get("/authors", (_req: Any, res: Any) => res.json({}))
    const server = await app.listen(0)
    servers.push(server)
    const warnings = logs.filter((l) => l.level === "warn" && /trailing slash/i.test(l.message))
    assert.strictEqual(warnings.length, 1, JSON.stringify(logs))
    assert.match(warnings[0].message, /GET \/books and \/books\//)
  })
})

describe("res.send() (F15 / F20)", () => {
  const routes = (app: Any) => {
    app.get("/buffer", (_req: Any, res: Any) => res.send(Buffer.from([0, 1, 2, 255])))
    app.get("/typed-buffer", (_req: Any, res: Any) => {
      res.setHeader("Content-Type", "image/png")
      res.send(Buffer.from([137, 80, 78, 71]))
    })
    app.get("/csv", (_req: Any, res: Any) => {
      res.setHeader("Content-Type", "text/csv")
      res.send("a,b\n1,2")
    })
    app.get("/html", (_req: Any, res: Any) => res.send("<b>hi</b>"))
    app.get("/object", (_req: Any, res: Any) => res.send({ a: 1 }))
    app.get("/empty", (_req: Any, res: Any) => res.status(204).send(null))
  }

  it('"legacy" (default in 2.6): unchanged, with one deprecation warning', async () => {
    const { url } = await serve(routes)
    const buffer = await fetch(`${url}/buffer`)
    assert.match(buffer.headers.get("content-type") ?? "", /application\/json/)
    const csv = await fetch(`${url}/csv`)
    assert.match(csv.headers.get("content-type") ?? "", /text\/html/)
    await fetch(`${url}/typed-buffer`)
    const deprecations = allLogs.filter((l) => l.level === "warn" && /"send"/.test(l.message))
    assert.strictEqual(deprecations.length, 1, JSON.stringify(deprecations))
  })

  it('"standard": Buffers as bytes, Content-Type kept (or defaults), objects as JSON, null empty', async () => {
    const { url } = await serve((app) => {
      app.setSetting("send", "standard")
      routes(app)
    })
    const buffer = await fetch(`${url}/buffer`)
    assert.strictEqual(buffer.headers.get("content-type"), "application/octet-stream")
    assert.deepStrictEqual([...new Uint8Array(await buffer.arrayBuffer())], [0, 1, 2, 255])
    const png = await fetch(`${url}/typed-buffer`)
    assert.strictEqual(png.headers.get("content-type"), "image/png")
    assert.deepStrictEqual([...new Uint8Array(await png.arrayBuffer())], [137, 80, 78, 71])
    const csv = await fetch(`${url}/csv`)
    assert.strictEqual(csv.headers.get("content-type"), "text/csv")
    assert.strictEqual(await csv.text(), "a,b\n1,2")
    assert.match((await fetch(`${url}/html`)).headers.get("content-type") ?? "", /text\/html/)
    assert.deepStrictEqual(await (await fetch(`${url}/object`)).json(), { a: 1 })
    const empty = await fetch(`${url}/empty`)
    assert.strictEqual(empty.status, 204)
    assert.strictEqual(await empty.text(), "")
  })

  it("an invalid send setting throws when set", () => {
    assert.throws(() => createServer().setSetting("send", "modern"), /"send"/)
  })
})

describe("streamed responses (F9 / I1)", () => {
  it("a handler that pipes a stream and returns works (no 500)", async () => {
    const { url } = await serve((app) =>
      app.get("/piped", (_req: Any, res: Any) => {
        res.setHeader("Content-Type", "text/plain")
        const source = new PassThrough()
        source.pipe(res)
        setTimeout(() => source.end("streamed later"), 20)
      })
    )
    const res = await fetch(`${url}/piped`)
    assert.strictEqual(res.status, 200)
    assert.strictEqual(await res.text(), "streamed later")
  })

  it("await res.stream(readable, { contentType, contentLength, filename })", async () => {
    let finished = false
    const { url } = await serve((app) =>
      app.get("/export", async (_req: Any, res: Any) => {
        await res.stream(Readable.from([Buffer.from("a,b\n"), Buffer.from("1,2\n")]), { contentType: "text/csv", contentLength: 8, filename: "export é.csv" })
        finished = true
      })
    )
    const res = await fetch(`${url}/export`)
    assert.strictEqual(await res.text(), "a,b\n1,2\n")
    assert.strictEqual(res.headers.get("content-type"), "text/csv")
    assert.strictEqual(res.headers.get("content-length"), "8")
    assert.strictEqual(res.headers.get("content-disposition"), `attachment; filename="export ?.csv"; filename*=UTF-8''export%20%C3%A9.csv`)
    assert.strictEqual(finished, true)
  })

  it("I16: res.stream(readable, { cacheControl }) sets it; the default stays private, no-cache", async () => {
    const { url } = await serve((app) => {
      app.get("/no-store", (_req: Any, res: Any) =>
        res.stream(Readable.from([Buffer.from("x")]), { cacheControl: "private, no-store" })
      )
      app.get("/default", (_req: Any, res: Any) => res.stream(Readable.from([Buffer.from("x")])))
    })
    const noStore = await fetch(`${url}/no-store`)
    assert.strictEqual(noStore.headers.get("cache-control"), "private, no-store")
    assert.strictEqual(await noStore.text(), "x")
    assert.strictEqual((await fetch(`${url}/default`)).headers.get("cache-control"), "private, no-cache")
  })

  it("a stream error after the headers destroys the connection (no truncated file taken as complete)", async () => {
    const { url } = await serve((app) =>
      app.get("/broken", async (_req: Any, res: Any) => {
        const source = new PassThrough()
        setTimeout(() => source.write("partial"), 10)
        setTimeout(() => source.destroy(new Error("disk read failed")), 30)
        await res.stream(source, { contentType: "text/plain" }).catch(() => {})
      })
    )
    await assert.rejects(async () => {
      const res = await fetch(`${url}/broken`)
      await res.text()
    })
  })
})

describe("res.sendFile()", () => {
  // The name from the query string (decoded), so traversal attempts reach sendFile as written
  const app = (options: Any = {}) =>
    serve((a) => a.get("/file", async (req: Any, res: Any) => res.sendFile(req.query.name, { root: filesDir, ...options })))

  it("type from the extension, Content-Length, Last-Modified, Accept-Ranges, private no-cache by default", async () => {
    const { url } = await app()
    const res = await fetch(`${url}/file?name=report.pdf`)
    assert.strictEqual(res.status, 200)
    assert.strictEqual(res.headers.get("content-type"), "application/pdf")
    assert.strictEqual(res.headers.get("content-length"), String(fs.statSync(path.join(filesDir, "report.pdf")).size))
    assert.ok(res.headers.get("last-modified"))
    assert.strictEqual(res.headers.get("accept-ranges"), "bytes")
    assert.strictEqual(res.headers.get("cache-control"), "private, no-cache")
    assert.strictEqual(await res.text(), "%PDF-1.4 0123456789abcdefghij")
  })

  it("maxAge: private, max-age=...; public: true: public, max-age=...", async () => {
    assert.strictEqual((await fetch(`${(await app({ maxAge: 60 })).url}/file?name=report.pdf`)).headers.get("cache-control"), "private, max-age=60")
    assert.strictEqual((await fetch(`${(await app({ maxAge: 60, public: true })).url}/file?name=report.pdf`)).headers.get("cache-control"), "public, max-age=60")
  })

  it("I16: cacheControl is the whole Cache-Control header (maxAge / public ignored for it), on 200, 206 and 304", async () => {
    const { url } = await app({ cacheControl: "private, no-store", maxAge: 60, public: true })
    const full = await fetch(`${url}/file?name=report.pdf`)
    assert.strictEqual(full.headers.get("cache-control"), "private, no-store")
    const part = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=0-3" } })
    assert.strictEqual(part.status, 206)
    assert.strictEqual(part.headers.get("cache-control"), "private, no-store")
    const lastModified = full.headers.get("last-modified")!
    const notModified = await fetch(`${url}/file?name=report.pdf`, { headers: { "if-modified-since": lastModified } })
    assert.strictEqual(notModified.status, 304)
    assert.strictEqual(notModified.headers.get("cache-control"), "private, no-store")
  })

  it("I16: an empty cacheControl is refused (500), nothing sent as the header", async () => {
    const { url } = await app({ cacheControl: "  " })
    const res = await fetch(`${url}/file?name=report.pdf`)
    assert.strictEqual(res.status, 500)
    assert.ok(
      logs.some((l) => /cacheControl must be a non-empty string/.test(l.message)),
      JSON.stringify(logs)
    )
  })

  it("filename and inline: Content-Disposition", async () => {
    const { url } = await app({ filename: "Rapport annuel é.pdf", inline: true })
    const res = await fetch(`${url}/file?name=report.pdf`)
    assert.strictEqual(res.headers.get("content-disposition"), `inline; filename="Rapport annuel ?.pdf"; filename*=UTF-8''Rapport%20annuel%20%C3%A9.pdf`)
  })

  it("a path outside root is refused (403), a missing file is 404", async () => {
    const { url } = await app()
    assert.strictEqual((await fetch(`${url}/file?name=..%2Fsecret.txt`)).status, 403)
    assert.strictEqual((await fetch(`${url}/file?name=missing.pdf`)).status, 404)
  })

  it("a single range: 206 with Content-Range; an unsatisfiable one: 416", async () => {
    const { url } = await app()
    const size = fs.statSync(path.join(filesDir, "report.pdf")).size
    const part = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=9-18" } })
    assert.strictEqual(part.status, 206)
    assert.strictEqual(part.headers.get("content-range"), `bytes 9-18/${size}`)
    assert.strictEqual(part.headers.get("content-length"), "10")
    assert.strictEqual(await part.text(), "0123456789")
    const suffix = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=-5" } })
    assert.strictEqual(await suffix.text(), "fghij")
    const bad = await fetch(`${url}/file?name=report.pdf`, { headers: { range: `bytes=${size + 10}-` } })
    assert.strictEqual(bad.status, 416)
    assert.strictEqual(bad.headers.get("content-range"), `bytes */${size}`)
  })

  it("several ranges: the whole file (200), no multipart answer", async () => {
    const { url } = await app()
    const res = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=0-1,5-6" } })
    assert.strictEqual(res.status, 200)
  })

  it("If-Range: the range only while Last-Modified matches (no mixing two versions)", async () => {
    const { url } = await app()
    const lastModified = (await fetch(`${url}/file?name=report.pdf`)).headers.get("last-modified")!
    const same = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=0-3", "if-range": lastModified } })
    assert.strictEqual(same.status, 206)
    const changed = await fetch(`${url}/file?name=report.pdf`, { headers: { range: "bytes=0-3", "if-range": "Wed, 01 Jan 2020 00:00:00 GMT" } })
    assert.strictEqual(changed.status, 200)
    assert.strictEqual((await changed.text()).length, 29)
  })

  it("If-Modified-Since: 304 when not modified", async () => {
    const { url } = await app()
    const lastModified = (await fetch(`${url}/file?name=report.pdf`)).headers.get("last-modified")!
    const res = await fetch(`${url}/file?name=report.pdf`, { headers: { "if-modified-since": lastModified } })
    assert.strictEqual(res.status, 304)
    assert.strictEqual(await res.text(), "")
    const older = await fetch(`${url}/file?name=report.pdf`, { headers: { "if-modified-since": "Wed, 01 Jan 2020 00:00:00 GMT" } })
    assert.strictEqual(older.status, 200)
  })
})

describe("parseXML (it parsed nothing: every element came back as text)", () => {
  it("elements, nesting, repeated children, self-closing children, attributes, entities", async () => {
    const { parseXML } = await import("../src/server/xmlParser.ts")
    assert.deepStrictEqual(parseXML("<a>plain</a>"), { a: "plain" })
    assert.deepStrictEqual(parseXML("<a><a>nested</a></a>"), { a: { a: "nested" } })
    assert.deepStrictEqual(parseXML('<note><t>hi</t><t>ho</t><u k="v &amp; w">x</u><e/></note>'), {
      note: { t: ["hi", "ho"], u: { _text: "x", "@k": "v & w" }, e: {} }
    })
    assert.deepStrictEqual(parseXML('<?xml version="1.0"?><!-- c --><r><i n="1"/></r>'), { r: { i: { "@n": "1" } } })
  })
})
