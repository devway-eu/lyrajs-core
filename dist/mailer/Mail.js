import { Config } from "../config/index.js";
const mailFrom = new Config().get("mailer.sender");
/** RFC 5322 header field name: printable ASCII, no colon or space */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const assertHeaderName = (name) => {
    if (!HEADER_NAME.test(name))
        throw new Error(`Invalid mail header name ${JSON.stringify(name)}`);
};
/**
 * A CR or LF in a header value would start a new header (Bcc: ...): every string going into a header is put on one
 * line. Applied when the mail is sent, so values changed after the constructor are covered too
 */
function oneLine(value) {
    if (typeof value === "string")
        return value.replace(/[\r\n]+/g, " ");
    if (Array.isArray(value))
        return value.map(oneLine);
    if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, oneLine(v)]));
    }
    return value;
}
export class Mail {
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
    constructor(to, subject, html, attachments = [], options = {}) {
        var _a, _b, _c;
        for (const name of Object.keys((_a = options.headers) !== null && _a !== void 0 ? _a : {}))
            assertHeaderName(name);
        this.from = (_b = options.from) !== null && _b !== void 0 ? _b : mailFrom;
        this.to = to;
        this.subject = subject;
        this.html = html;
        this.attachments = attachments;
        this.replyTo = options.replyTo;
        this.cc = options.cc;
        this.bcc = options.bcc;
        this.text = options.text;
        this.headers = { ...((_c = options.headers) !== null && _c !== void 0 ? _c : {}) };
        this.list = options.list;
        this.priority = options.priority;
    }
    addAttachment(attachment) {
        this.attachments.push(attachment);
        return this;
    }
    /**
     * The nodemailer message: header values on one line, header names checked
     * @throws {Error} - A header name that isn't a token
     */
    toMessage() {
        var _a, _b;
        for (const name of Object.keys((_a = this.headers) !== null && _a !== void 0 ? _a : {}))
            assertHeaderName(name);
        const message = {
            from: oneLine(this.from),
            to: oneLine(this.to),
            subject: oneLine(this.subject),
            html: this.html,
            attachments: this.attachments,
            headers: oneLine((_b = this.headers) !== null && _b !== void 0 ? _b : {})
        };
        if (this.replyTo !== undefined)
            message.replyTo = oneLine(this.replyTo);
        if (this.cc !== undefined)
            message.cc = oneLine(this.cc);
        if (this.bcc !== undefined)
            message.bcc = oneLine(this.bcc);
        if (this.text !== undefined)
            message.text = this.text;
        if (this.list !== undefined)
            message.list = oneLine(this.list);
        if (this.priority !== undefined)
            message.priority = this.priority;
        return message;
    }
}
//# sourceMappingURL=Mail.js.map