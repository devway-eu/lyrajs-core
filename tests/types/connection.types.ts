/**
 * Type-level tests (F31), checked by tests/TypedResults.test.ts with `tsc -p tests/types`.
 * Never run: each line must compile, each @ts-expect-error must be an error.
 * database.yaml's connection keys, the exported pool helpers, and the mailer on nodemailer 10's own types.
 */
import { mailer } from "@/core/mailer"
import { Mail } from "@/core/mailer/Mail"
import {
  addConnectionHint,
  createDatabasePool,
  type DatabaseConnectionOptions,
  resolveConnectionOptions
} from "@/core/orm/connectionOptions"
import type { DbConfig } from "@/core/types"

const fromEnv: Partial<DbConfig> = { socket_path: "", ssl: "true", allow_public_key_retrieval: "false" }
const fromYaml: Partial<DbConfig> = {
  ssl: { ca: "certs/ca.pem", reject_unauthorized: true },
  allow_public_key_retrieval: true
}
const options: DatabaseConnectionOptions = resolveConnectionOptions({ ...fromEnv, ...fromYaml })
const tls: boolean | undefined = options.ssl?.rejectUnauthorized

const pool = createDatabasePool({ host: "localhost", user: "app", connectionLimit: 5 }, fromEnv)
export const rows = pool.query("SELECT 1")
export const hinted: unknown = addConnectionHint(new Error("x"))

// @ts-expect-error ssl takes ca / reject_unauthorized, not node's names
export const wrong: Partial<DbConfig> = { ssl: { rejectUnauthorized: false } }

// mailer.send answers nodemailer's SMTP info
export const sent = mailer.send(new Mail("a@example.com", "Hi", "<p>Hi</p>")).then((info) => {
  const id: string = info.messageId
  const accepted: (string | { name: string; address: string })[] = info.accepted
  return [id, accepted, tls]
})
