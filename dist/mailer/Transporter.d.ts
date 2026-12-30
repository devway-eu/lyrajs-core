import { type SMTPTransportOptions } from "nodemailer";
export declare const Transporter: import("nodemailer").Mail<import("nodemailer").SMTPSentMessageInfo, SMTPTransportOptions>;
/**
 * Verify SMTP connection
 * Useful for testing configuration on startup
 */
export declare function verifyMailerConnection(): Promise<boolean>;
