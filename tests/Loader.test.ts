import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * The project module loader (User, UserRepository, AppFixtures): every caller waits for the same load. A caller
 * arriving while the first load ran used to get nothing, so the first authenticated requests after startup were
 * treated as anonymous.
 */

let leave: () => void

before(() => {
  leave = enterTmpProject()
  const repository = path.join(process.cwd(), "src", "repository")
  fs.mkdirSync(repository, { recursive: true })
  fs.writeFileSync(path.join(repository, "UserRepository.ts"), "export class UserRepository { marker = 'project' }\n")
})

after(() => leave?.())

describe("loader", () => {
  it("concurrent first calls all get the project's UserRepository", async () => {
    const { getUserRepository, getUser } = await import("../src/loader/index.ts")
    const [first, second, third] = await Promise.all([getUserRepository(), getUserRepository(), getUser().then(() => getUserRepository())])
    assert.ok(first, "first caller")
    assert.strictEqual(second, first, "second caller (arrived during the load)")
    assert.strictEqual(third, first)
    assert.strictEqual(new first().marker, "project")
  })
})
