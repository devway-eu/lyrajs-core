import { before, describe, it } from "node:test"
import * as assert from "node:assert"

/**
 * F4: client IP from the `trust proxy` setting (same model as Express / proxy-addr).
 * The chain is read from the socket outwards: the socket address, then the header's addresses right to left.
 * The client is the first address that isn't trusted (or the furthest one when all are).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let compileTrust: Any
let resolveClientIp: Any

before(async () => {
  ;({ compileTrust, resolveClientIp } = await import("../src/server/clientIp.ts"))
})

const req = (remoteAddress: string | undefined, headers: Record<string, string> = {}) => ({
  socket: { remoteAddress },
  headers
})
const ip = (r: Any, trust: Any, header?: string) => resolveClientIp(r, compileTrust(trust), header)

describe("trust proxy: false (default)", () => {
  it("answers the socket address and ignores the headers", () => {
    assert.strictEqual(ip(req("203.0.113.7", { "x-forwarded-for": "1.1.1.1" }), false), "203.0.113.7")
    assert.strictEqual(ip(req("203.0.113.7", { "x-real-ip": "1.1.1.1" }), false, "x-real-ip"), "203.0.113.7")
  })

  it("no socket address: 'unknown'", () => {
    assert.strictEqual(ip(req(undefined), false), "unknown")
  })

  it("an IPv4-mapped IPv6 socket address is normalized", () => {
    assert.strictEqual(ip(req("::ffff:203.0.113.7"), false), "203.0.113.7")
  })
})

describe("trust proxy: a number of hops", () => {
  it("1 hop: the address the proxy added, not the spoofed left part", () => {
    // the client sent "6.6.6.6", nginx appended the real client 198.51.100.4
    const r = req("10.0.0.2", { "x-forwarded-for": "6.6.6.6, 198.51.100.4" })
    assert.strictEqual(ip(r, 1), "198.51.100.4")
  })

  it("2 hops (CDN + nginx)", () => {
    const r = req("10.0.0.2", { "x-forwarded-for": "6.6.6.6, 198.51.100.4, 172.16.0.9" })
    assert.strictEqual(ip(r, 2), "198.51.100.4")
  })

  it("more hops than addresses: the furthest one", () => {
    assert.strictEqual(ip(req("10.0.0.2", { "x-forwarded-for": "198.51.100.4" }), 5), "198.51.100.4")
  })

  it("no header: the socket address", () => {
    assert.strictEqual(ip(req("10.0.0.2"), 1), "10.0.0.2")
  })
})

describe("trust proxy: true", () => {
  it("the leftmost address", () => {
    assert.strictEqual(ip(req("10.0.0.2", { "x-forwarded-for": "198.51.100.4, 10.0.0.1" }), true), "198.51.100.4")
  })
})

describe("trust proxy: addresses, CIDRs, presets", () => {
  it("a trusted socket peer: the first untrusted address from the right", () => {
    const r = req("127.0.0.1", { "x-forwarded-for": "6.6.6.6, 198.51.100.4" })
    assert.strictEqual(ip(r, "loopback"), "198.51.100.4")
  })

  it("an untrusted socket peer: its own address, the header is ignored", () => {
    const r = req("203.0.113.7", { "x-forwarded-for": "1.1.1.1" })
    assert.strictEqual(ip(r, "loopback"), "203.0.113.7")
  })

  it("several trusted proxies (presets and CIDRs, as an array or a comma-separated string)", () => {
    const r = req("127.0.0.1", { "x-forwarded-for": "6.6.6.6, 198.51.100.4, 10.1.2.3" })
    assert.strictEqual(ip(r, ["loopback", "10.0.0.0/8"]), "198.51.100.4")
    assert.strictEqual(ip(r, "loopback, 10.0.0.0/8"), "198.51.100.4")
    assert.strictEqual(ip(r, "loopback, uniquelocal"), "198.51.100.4")
  })

  it("IPv6 addresses and CIDRs", () => {
    const r = req("::1", { "x-forwarded-for": "2001:db8::5, fd00::3" })
    assert.strictEqual(ip(r, ["loopback", "fd00::/8"]), "2001:db8::5")
  })

  it("linklocal preset", () => {
    assert.strictEqual(ip(req("169.254.1.1", { "x-forwarded-for": "198.51.100.4" }), "linklocal"), "198.51.100.4")
  })

  it("ports and brackets in the header are dropped", () => {
    assert.strictEqual(ip(req("127.0.0.1", { "x-forwarded-for": "198.51.100.4:51234" }), "loopback"), "198.51.100.4")
    assert.strictEqual(ip(req("127.0.0.1", { "x-forwarded-for": "[2001:db8::5]:443" }), "loopback"), "2001:db8::5")
  })

  it("a value that isn't an address stops the walk at the last valid one", () => {
    const r = req("127.0.0.1", { "x-forwarded-for": "not-an-ip, 10.1.2.3" })
    assert.strictEqual(ip(r, ["loopback", "10.0.0.0/8"]), "10.1.2.3")
  })

  it("a Unix socket peer (no address) counts as loopback", () => {
    assert.strictEqual(ip(req(undefined, { "x-forwarded-for": "198.51.100.4" }), "loopback"), "198.51.100.4")
  })
})

describe("client ip header: a single-value header (X-Real-IP)", () => {
  it("read only when the socket peer is trusted", () => {
    assert.strictEqual(ip(req("127.0.0.1", { "x-real-ip": "198.51.100.4" }), "loopback", "x-real-ip"), "198.51.100.4")
    assert.strictEqual(ip(req("203.0.113.7", { "x-real-ip": "198.51.100.4" }), "loopback", "x-real-ip"), "203.0.113.7")
    assert.strictEqual(ip(req("127.0.0.1", { "x-real-ip": "198.51.100.4" }), 1, "x-real-ip"), "198.51.100.4")
  })

  it("X-Forwarded-For is ignored when another header is configured", () => {
    const r = req("127.0.0.1", { "x-forwarded-for": "6.6.6.6" })
    assert.strictEqual(ip(r, "loopback", "x-real-ip"), "127.0.0.1")
  })
})

describe("invalid settings throw a clear error", () => {
  for (const value of [-1, 1.5, "nope", ["10.0.0.0/99"], "300.1.1.1", {}, null]) {
    it(`trust proxy ${JSON.stringify(value)}`, () => {
      assert.throws(() => compileTrust(value), /trust proxy/)
    })
  }
})
