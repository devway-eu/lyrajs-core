import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * I10: FileManager operations inside a root (scope()), every path checked: traversal in any form (POSIX and Windows:
 * backslashes, drive letters, UNC, mixed), absolute paths and symbolic links pointing outside the root are refused.
 * The root itself may be a link. preserveOriginalName gets a safe base name (reserved Windows names, trailing dots /
 * spaces, separators).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let FileManager: Any
let safeFileName: Any
let errors: Any
let base = ""
let root = ""
let outside = ""

before(async () => {
  ;({ FileManager, safeFileName } = await import("../src/services/FileManager.ts"))
  errors = await import("../src/errors/index.ts")
  base = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-fm-"))
  root = path.join(base, "root")
  outside = path.join(base, "outside")
  fs.mkdirSync(root)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret")
})

after(() => fs.rmSync(base, { recursive: true, force: true }))

const forbidden = (e: Any) => e instanceof errors.ForbiddenException

describe("operations inside a root", () => {
  it("write / read / exists / stat / size / list / copy / move / remove / mkdir", async () => {
    const files = new FileManager().scope(root)
    await files.write("docs/a.txt", "hello") // parent folders created
    assert.strictEqual(await files.exists("docs/a.txt"), true)
    assert.strictEqual(await files.exists("docs/missing.txt"), false)
    assert.strictEqual((await files.read("docs/a.txt")).toString("utf8"), "hello")
    assert.strictEqual(await files.size("docs/a.txt"), 5)
    const stat = await files.stat("docs")
    assert.strictEqual(stat.isDirectory, true)
    assert.ok(stat.modifiedAt instanceof Date)

    await files.copy("docs/a.txt", "docs/b.txt")
    await files.move("docs/b.txt", "archive/c.txt")
    assert.deepStrictEqual((await files.list("docs")).sort(), ["a.txt"])
    assert.deepStrictEqual(await files.list("archive"), ["c.txt"])

    await files.mkdir("empty/deep")
    assert.strictEqual((await files.stat("empty/deep")).isDirectory, true)
    await files.remove("archive", { recursive: true })
    assert.strictEqual(await files.exists("archive"), false)
    await files.remove("docs/a.txt")
    assert.strictEqual(await files.exists("docs/a.txt"), false)
  })

  it("streams: writeStream / readStream", async () => {
    const files = new FileManager().scope(root)
    const out = await files.writeStream("stream/s.txt")
    await new Promise<void>((resolve) => out.end("streamed", resolve))
    const chunks: Buffer[] = []
    for await (const chunk of await files.readStream("stream/s.txt")) chunks.push(chunk as Buffer)
    assert.strictEqual(Buffer.concat(chunks).toString(), "streamed")
  })

  it("scope() roots are separate", async () => {
    const one = new FileManager().scope(path.join(base, "one"))
    const two = new FileManager().scope(path.join(base, "two"))
    await one.write("x.txt", "1")
    assert.strictEqual(await two.exists("x.txt"), false)
  })

  it("a path that goes down and back up but stays inside is fine", async () => {
    const files = new FileManager().scope(root)
    await files.write("sub/../inside.txt", "ok")
    assert.strictEqual(fs.readFileSync(path.join(root, "inside.txt"), "utf8"), "ok")
  })
})

describe("traversal is refused (403), in every form", () => {
  const attempts = [
    "../outside/secret.txt",
    "a/../../outside/secret.txt",
    "a/./../../outside/secret.txt",
    "..\\outside\\secret.txt",
    "..\\..\\config",
    "..\\/..\\/outside",
    "a\\..\\..\\outside",
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    "c:/Windows/win.ini",
    "\\\\server\\share\\file.txt",
    "//server/share/file.txt",
    "file\u0000.txt"
  ]
  for (const attempt of attempts) {
    it(JSON.stringify(attempt), async () => {
      const files = new FileManager().scope(root)
      await assert.rejects(() => files.read(attempt), forbidden)
      await assert.rejects(() => files.write(attempt, "x"), forbidden)
      await assert.rejects(() => files.remove(attempt, { recursive: true }), forbidden)
    })
  }

  it("move / copy check both paths", async () => {
    const files = new FileManager().scope(root)
    await files.write("m.txt", "m")
    await assert.rejects(() => files.move("m.txt", "../outside/m.txt"), forbidden)
    await assert.rejects(() => files.copy("../outside/secret.txt", "stolen.txt"), forbidden)
    assert.strictEqual(fs.existsSync(path.join(outside, "m.txt")), false)
  })

  it("a name that only looks encoded stays a file name inside the root", async () => {
    const files = new FileManager().scope(root)
    await files.write("..%2F..%2Foutside", "literal")
    assert.ok(fs.existsSync(path.join(root, "..%2F..%2Foutside")))
  })

  it("the existing upload methods are guarded too (deleteFile, getFilePath, fileExists)", async () => {
    const files = new FileManager().scope(root)
    await assert.rejects(() => files.deleteFile("../outside/secret.txt"), forbidden)
    assert.throws(() => files.getFilePath("..\\outside\\secret.txt"), forbidden)
    assert.throws(() => files.fileExists("../outside/secret.txt"), forbidden)
    assert.ok(fs.existsSync(path.join(outside, "secret.txt")))
  })
})

describe("symbolic links", () => {
  it("a link inside the root pointing outside is refused", async () => {
    const link = path.join(root, "escape")
    fs.symlinkSync(outside, link, "junction") // a junction needs no privilege on Windows
    const files = new FileManager().scope(root)
    await assert.rejects(() => files.read("escape/secret.txt"), forbidden)
    await assert.rejects(() => files.list("escape"), forbidden)
    await assert.rejects(() => files.write("escape/new.txt", "x"), forbidden)
    assert.strictEqual(fs.existsSync(path.join(outside, "new.txt")), false)
  })

  it("the root itself may be a link (e.g. to another disk)", async () => {
    const target = path.join(base, "real-disk")
    fs.mkdirSync(target)
    const linkedRoot = path.join(base, "linked-root")
    fs.symlinkSync(target, linkedRoot, "junction")
    const files = new FileManager().scope(linkedRoot)
    await files.write("ok.txt", "through the link")
    assert.strictEqual(fs.readFileSync(path.join(target, "ok.txt"), "utf8"), "through the link")
  })
})

describe("preserveOriginalName: a safe base name", () => {
  for (const [name, expected] of [
    ["report.pdf", "report.pdf"],
    ["../../src/server.ts", "server.ts"],
    ["..\\..\\config\\security.yaml", "security.yaml"],
    ["C:\\Users\\me\\photo.jpg", "photo.jpg"],
    ["CON", "_CON"],
    ["nul.txt", "_nul.txt"],
    ["COM1.log", "_COM1.log"],
    ["lpt9", "_lpt9"],
    ["name. . .", "name"],
    ["trailing   ", "trailing"],
    ['bad<>:"|?*chars.txt', "bad_______chars.txt"],
    ["..", "file"],
    ["", "file"]
  ] as const) {
    it(`${JSON.stringify(name)} → ${JSON.stringify(expected)}`, () => {
      assert.strictEqual(safeFileName(name), expected)
    })
  }

  it("uploadFile with a hostile name and preserveOriginalName writes inside the root", async () => {
    const files = new FileManager().scope(root)
    const info = await files.uploadFile({ name: "../../outside/pwned.txt", data: Buffer.from("x"), size: 1, mimetype: "text/plain" }, { preserveOriginalName: true })
    assert.strictEqual(info.filename, "pwned.txt")
    assert.ok(fs.existsSync(path.join(root, "pwned.txt")))
    assert.strictEqual(fs.existsSync(path.join(outside, "pwned.txt")), false)
  })

  it("a disk-stored upload (file.path) is moved, not copied", async () => {
    const temp = path.join(base, "upload-temp")
    fs.writeFileSync(temp, "from disk")
    const files = new FileManager().scope(root)
    const info = await files.uploadFile({ name: "d.txt", path: temp, size: 9, mimetype: "text/plain" })
    assert.strictEqual(fs.existsSync(temp), false)
    assert.strictEqual(fs.readFileSync(info.path, "utf8"), "from disk")
  })
})
