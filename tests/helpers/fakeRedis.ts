import { EventEmitter } from "node:events"

/**
 * In-memory stand-in for an ioredis client, for cache manager and rate limit store tests.
 * Covers the commands LyraJS uses, key expiry, and outages:
 * - goDown(): every command rejects (as ioredis does once its retries are exhausted), "close" is emitted
 * - hang(): every command stays pending (a slow / unreachable server, still connected)
 * - recover(): the stall ends without a reconnect (no "ready" event): the pending commands are applied late, in
 *   order, and answered; new commands work again
 * - comeBack(): commands work again and "ready" is emitted (as ioredis does after reconnecting)
 * - failNext(message): the next command is answered with a Redis error reply (the server is fine)
 */
export class FakeRedis extends EventEmitter {
  status = "ready"
  data = new Map<string, { value: string; expiresAt: number | null }>()
  commands: string[] = []
  private down = false
  private hanging = false
  private scanRest: string[] = []
  private pending: (() => void)[] = []
  private nextReplyError: string | null = null
  disconnected = false

  goDown() {
    this.down = true
    this.status = "reconnecting"
    this.emit("close")
  }

  hang() {
    this.hanging = true
  }

  recover() {
    this.hanging = false
    for (const run of this.pending.splice(0)) run()
  }

  failNext(message: string) {
    this.nextReplyError = message
  }

  /** ioredis' forced close (no QUIT) */
  disconnect() {
    this.disconnected = true
    this.status = "end"
  }

  comeBack() {
    this.down = false
    this.hanging = false
    this.status = "ready"
    this.emit("ready")
  }

  /** Keys currently stored (expired ones left out) */
  keys(): string[] {
    this.purge()
    return [...this.data.keys()].sort()
  }

  private purge() {
    const now = Date.now()
    for (const [key, entry] of this.data) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) this.data.delete(key)
    }
  }

  private run<T>(name: string, fn: () => T): Promise<T> {
    this.commands.push(name)
    if (this.hanging) {
      return new Promise<T>((resolve, reject) =>
        this.pending.push(() => {
          try {
            this.purge()
            resolve(fn())
          } catch (error) {
            reject(error)
          }
        })
      )
    }
    if (this.down) return Promise.reject(new Error("Connection is closed."))
    if (this.nextReplyError) {
      const error = Object.assign(new Error(this.nextReplyError), { name: "ReplyError" })
      this.nextReplyError = null
      return Promise.reject(error)
    }
    this.purge()
    return Promise.resolve(fn())
  }

  get(key: string) {
    return this.run("get", () => this.data.get(key)?.value ?? null)
  }

  mget(keys: string[]) {
    return this.run("mget", () => keys.map((k) => this.data.get(k)?.value ?? null))
  }

  set(key: string, value: string) {
    return this.run("set", () => {
      this.data.set(key, { value, expiresAt: null })
      return "OK"
    })
  }

  setex(key: string, seconds: number, value: string) {
    return this.run("setex", () => {
      if (!Number.isInteger(seconds) || seconds <= 0) throw new Error("ERR invalid expire time in 'setex' command")
      this.data.set(key, { value, expiresAt: Date.now() + seconds * 1000 })
      return "OK"
    })
  }

  del(...keys: string[]) {
    return this.run("del", () => keys.filter((k) => this.data.delete(k)).length)
  }

  exists(key: string) {
    return this.run("exists", () => (this.data.has(key) ? 1 : 0))
  }

  incrby(key: string, amount: number) {
    return this.run("incrby", () => {
      const entry = this.data.get(key)
      const value = Number(entry?.value ?? 0) + amount
      this.data.set(key, { value: String(value), expiresAt: entry?.expiresAt ?? null })
      return value
    })
  }

  decrby(key: string, amount: number) {
    return this.incrby(key, -amount)
  }

  expire(key: string, seconds: number) {
    return this.run("expire", () => {
      const entry = this.data.get(key)
      if (!entry) return 0
      entry.expiresAt = Date.now() + seconds * 1000
      return 1
    })
  }

  ttl(key: string) {
    return this.run("ttl", () => {
      const entry = this.data.get(key)
      if (!entry) return -2
      if (entry.expiresAt === null) return -1
      return Math.ceil((entry.expiresAt - Date.now()) / 1000)
    })
  }

  scan(cursor: string | number, ...args: (string | number)[]) {
    return this.run("scan", () => {
      const matchIndex = args.findIndex((a) => String(a).toUpperCase() === "MATCH")
      const pattern = matchIndex >= 0 ? String(args[matchIndex + 1]) : "*"
      const regex = new RegExp(
        "^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$"
      )
      // Two pages, to exercise the cursor loop. Like Redis, a key present for the whole iteration is returned
      // even when keys are deleted between pages: the matches are taken when the iteration starts.
      if (String(cursor) === "0") {
        const matches = [...this.data.keys()].filter((k) => regex.test(k)).sort()
        if (matches.length <= 1) return ["0", matches]
        const half = Math.ceil(matches.length / 2)
        this.scanRest = matches.slice(half)
        return ["1", matches.slice(0, half)]
      }
      const rest = this.scanRest
      this.scanRest = []
      return ["0", rest.filter((k) => this.data.has(k))]
    })
  }

  /** Only the rate limit script: INCR, PEXPIRE on the first hit (or a lost expiry), answer { count, pttl } */
  eval(script: string, numKeys: number, key: string, windowMs: string | number) {
    return this.run("eval", () => {
      if (!script.includes("INCR") || numKeys !== 1) throw new Error("FakeRedis: unexpected script")
      const now = Date.now()
      const entry = this.data.get(key)
      const count = Number(entry?.value ?? 0) + 1
      let expiresAt = entry?.expiresAt ?? null
      if (count === 1 || expiresAt === null) expiresAt = now + Number(windowMs)
      this.data.set(key, { value: String(count), expiresAt })
      return [count, expiresAt - now]
    })
  }

  quit() {
    return this.run("quit", () => "OK")
  }
}
