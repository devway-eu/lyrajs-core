export interface Attachment {
    filename: string;
    path?: string;
    content?: Buffer;
    contentType?: string;
}
/** An address: "a@example.com", '"Name" <a@example.com>' or { name, address } */
export type MailAddress = string | {
    name: string;
    address: string;
};
/** A List-* header value: a URL / address, or { url, comment } (see nodemailer's "list" option) */
export type MailListValue = string | {
    url: string;
    comment?: string;
} | (string | {
    url: string;
    comment?: string;
})[];
/** Options of new Mail(), passed to nodemailer */
export interface MailOptions {
    /** Sender (default: mailer.sender in config/mailer.yaml) */
    from?: MailAddress;
    replyTo?: MailAddress | MailAddress[];
    cc?: MailAddress | MailAddress[];
    bcc?: MailAddress | MailAddress[];
    /** Plain-text part, next to the HTML one */
    text?: string;
    /** Extra headers; names must be RFC 5322 tokens */
    headers?: Record<string, string>;
    /**
     * List-* headers, e.g. { unsubscribe: { url, comment } } gives List-Unsubscribe. For one-click unsubscribe
     * (RFC 8058) add headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
     */
    list?: Record<string, MailListValue>;
    priority?: "high" | "normal" | "low";
}
export declare class Mail {
    from: MailAddress;
    to: string | string[];
    subject: string;
    html: string;
    attachments: Attachment[];
    replyTo?: MailAddress | MailAddress[];
    cc?: MailAddress | MailAddress[];
    bcc?: MailAddress | MailAddress[];
    text?: string;
    headers: Record<string, string>;
    list?: Record<string, MailListValue>;
    priority?: "high" | "normal" | "low";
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
    constructor(to: string | string[], subject: string, html: string, attachments?: Attachment[], options?: MailOptions);
    addAttachment(attachment: Attachment): this;
    /**
     * The nodemailer message: header values on one line, header names checked
     * @throws {Error} - A header name that isn't a token
     */
    toMessage(): Record<string, unknown>;
}
