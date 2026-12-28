import { Config } from "@/core/config"

const mailFrom = new Config().get("mailer.sender")

export interface Attachment {
  filename: string
  path?: string // File path
  content?: Buffer // File buffer
  contentType?: string // MIME type
}

/** An address: "a@example.com", '"Name" <a@example.com>' or { name, address } */
export type MailAddress = string | { name: string; address: string }

/** A List-* header value: a URL / address, or { url, comment } (see nodemailer's "list" option) */
export type MailListValue = string | { url: string; comment?: string } | (string | { url: string; comment?: string })[]

/** Options of new Mail(), passed to nodemailer */
export interface MailOptions {
  /** Sender (default: mailer.sender in config/mailer.yaml) */
  from?: MailAddress
  replyTo?: MailAddress | MailAddress[]
  cc?: MailAddress | MailAddress[]
  bcc?: MailAddress | MailAddress[]
  /** Plain-text part, next to the HTML one */
  text?: string
  /** Extra headers; names must be RFC 5322 tokens */
  headers?: Record<string, string>
  /**
   * List-* headers, e.g. { unsubscribe: { url, comment } } gives List-Unsubscribe. For one-click unsubscribe
   * (RFC 8058) add headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
   */
  list?: Record<string, MailListValue>
  priority?: "high" | "normal" | "low"
}

/** RFC 5322 header field name: printable ASCII, no colon or space */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

const assertHeaderName = (name: string) => {
  if (!HEADER_NAME.test(name)) throw new Error(`Invalid mail header name ${JSON.stringify(name)}`)
}

/**
 * A CR or LF in a header value would start a new header (Bcc: ...): every string going into a header is put on one
 * line. Applied when the mail is sent, so values changed after the constructor are covered too
 */
function oneLine<T>(value: T): T {
  if (typeof value === "string") return value.replace(/[\r\n]+/g, " ") as T
  if (Array.isArray(value)) return value.map(oneLine) as T
  if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, oneLine(v)])) as T
  }
  return value
}

export class Mail {
  public from: MailAddress
  public to: string | string[]
  public subject: string
  public html: string
  public attachments: Attachment[]
  public replyTo?: MailAddress | MailAddress[]
  public cc?: MailAddress | MailAddress[]
  public bcc?: MailAddress | MailAddress[]
  public text?: string
  public headers: Record<string, string>
  public list?: Record<string, MailListValue>
  public priority?: "high" | "normal" | "low"

  /**
   * @param {string | string[]} to - Recipient(s)
   * @param {string} subject - Subject
   * @param {string} html - HTML body
   * @param {Attachment[]} [attachments] - Attachments
   * @param {MailOptions} [options] - from, replyTo, cc, bcc, text, headers, list, priority
   * @example
   * new Mail(user.email, "Your digest", html, [], {
   *   text,
   *   list: { unsubscribe: { url: unsubscribeUrl, comment: "Unsubscribe" } },
   *   headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
   * })
   */
  constructor(to: string | string[], subject: string, html: string, attachments: Attachment[] = [], options: MailOptions = {}) {
    for (const name of Object.keys(options.headers ?? {})) assertHeaderName(name)
    this.from = options.from ?? mailFrom
    this.to = to
    this.subject = subject
    this.html = html
    this.attachments = attachments
    this.replyTo = options.replyTo
    this.cc = options.cc
    this.bcc = options.bcc
    this.text = options.text
    this.headers = { ...(options.headers ?? {}) }
    this.list = options.list
    this.priority = options.priority
  }

  addAttachment(attachment: Attachment) {
    this.attachments.push(attachment)
    return this
  }

  /**
   * The nodemailer message: header values on one line, header names checked
   * @throws {Error} - A header name that isn't a token
   */
  toMessage(): Record<string, unknown> {
    for (const name of Object.keys(this.headers ?? {})) assertHeaderName(name)
    const message: Record<string, unknown> = {
      from: oneLine(this.from),
      to: oneLine(this.to),
      subject: oneLine(this.subject),
      html: this.html,
      attachments: this.attachments,
      headers: oneLine(this.headers ?? {})
    }
    if (this.replyTo !== undefined) message.replyTo = oneLine(this.replyTo)
    if (this.cc !== undefined) message.cc = oneLine(this.cc)
    if (this.bcc !== undefined) message.bcc = oneLine(this.bcc)
    if (this.text !== undefined) message.text = this.text
    if (this.list !== undefined) message.list = oneLine(this.list)
    if (this.priority !== undefined) message.priority = this.priority
    return message
  }
}
