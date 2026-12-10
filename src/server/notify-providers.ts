/**
 * Email and text-message providers. Chosen by environment variables, so the
 * owner can use either, both, or neither:
 *
 *   Email  NOTIFY_EMAIL_PROVIDER=microsoft365  Microsoft 365 via Microsoft Graph sendMail
 *                                          (EMAIL_GRAPH_TENANT_ID / _CLIENT_ID / _CLIENT_SECRET; an app
 *                                          registration with Mail.Send, limited to the sending mailbox)
 *          NOTIFY_EMAIL_PROVIDER=smtp      any SMTP mailbox (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD)
 *          NOTIFY_EMAIL_PROVIDER=sendgrid  SendGrid (SENDGRID_API_KEY)
 *          plus NOTIFY_EMAIL_FROM          the sender address
 *   Texts  NOTIFY_SMS_PROVIDER=twilio      Twilio (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
 *                                          and TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID)
 *          NOTIFY_SMS_PROVIDER=ringcentral RingCentral (RINGCENTRAL_CLIENT_ID, RINGCENTRAL_CLIENT_SECRET,
 *                                          RINGCENTRAL_JWT; optional RINGCENTRAL_FROM_NUMBER, else the
 *                                          JWT user's first texting number; RINGCENTRAL_SERVER)
 *   Either NOTIFY_*_PROVIDER=log           development only: writes to the server log
 *
 * Secrets are read from the environment at send time and never logged.
 */
import { renderEmail } from "./email-template";
import { fetchWithRetry, redact } from "./integrations/http";
import { log } from "./log";

export type ExternalChannel = "email" | "sms" | "push";

export interface Recipient {
  userId: string;
  email: string;
  displayName: string;
  mobilePhone: string | null;
}
export interface OutgoingMessage {
  title: string;
  body: string;
  /** Absolute link into the app, added to emails and texts. */
  link: string;
  /** Button text in emails (default "Open Shift HQ"). */
  ctaLabel?: string;
  /** Small print in emails (default: how to change notification settings). */
  footer?: string;
  /** A link after the small print in emails. */
  footerLink?: { label: string; href: string };
  /** Files attached to emails (ignored by texts). Keep them small: Microsoft 365 allows about 3 MB. */
  attachments?: { filename: string; contentType: string; content: Buffer }[];
}

export interface NotificationProvider {
  channel: ExternalChannel;
  name: string;
  send(to: Recipient, msg: OutgoingMessage): Promise<void>;
}

const env = (k: string) => {
  const v = process.env[k];
  return v && v.trim() ? v.trim() : undefined;
};

export function logProvider(channel: ExternalChannel): NotificationProvider {
  return {
    channel,
    name: "log",
    async send(to, msg) {
      log.info("notification.log_provider", { channel, userId: to.userId, title: msg.title });
    },
  };
}

/** The branded HTML email and its plain-text alternative. */
export const emailFor = (to: Recipient, m: OutgoingMessage) => renderEmail({ firstName: to.displayName.split(" ")[0] || "there", title: m.title, body: m.body, link: m.link, ctaLabel: m.ctaLabel, footer: m.footer, footerLink: m.footerLink });
const fromName = () => env("NOTIFY_EMAIL_FROM_NAME") ?? "Shift HQ";

/** Microsoft 365: Graph `POST /users/{sender}/sendMail` with an app-only token (client credentials). */
export function microsoft365Provider(fetchImpl: typeof fetch = fetch): NotificationProvider | undefined {
  const tenant = env("EMAIL_GRAPH_TENANT_ID") ?? env("CENSUS_GRAPH_TENANT_ID");
  const clientId = env("EMAIL_GRAPH_CLIENT_ID") ?? env("CENSUS_GRAPH_CLIENT_ID");
  const secret = env("EMAIL_GRAPH_CLIENT_SECRET") ?? env("CENSUS_GRAPH_CLIENT_SECRET");
  const from = env("NOTIFY_EMAIL_FROM");
  if (!tenant || !clientId || !secret || !from) return undefined;
  let token: { value: string; until: number } | undefined;
  const getToken = async () => {
    if (token && token.until > Date.now()) return token.value;
    const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: secret, scope: "https://graph.microsoft.com/.default" }),
    });
    if (!res.ok) throw new Error(res.status === 400 || res.status === 401 ? "Microsoft 365 refused Shift HQ's sign-in for sending email. Check the app registration's IDs and secret." : `Microsoft 365 sign-in failed (HTTP ${res.status}).`);
    const j = (await res.json()) as { access_token: string; expires_in?: number };
    token = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 300) * 1000 };
    return token.value;
  };
  return {
    channel: "email",
    name: "microsoft365",
    async send(to, m) {
      const { html } = emailFor(to, m);
      const res = await fetchImpl(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(from)}/sendMail`, {
        method: "POST",
        headers: { authorization: `Bearer ${await getToken()}`, "content-type": "application/json" },
        body: JSON.stringify({ message: { subject: m.title, body: { contentType: "HTML", content: html }, toRecipients: [{ emailAddress: { address: to.email, name: to.displayName } }], ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.contentType, contentBytes: a.content.toString("base64") })) } : {}) }, saveToSentItems: false }),
      });
      if (res.status === 401) token = undefined;
      if (res.status === 403) throw new Error(`Microsoft 365 says Shift HQ isn't allowed to send as ${from}. The app registration needs the Mail.Send application permission (with admin consent), and the access policy must include that mailbox.`);
      if (res.status === 404) throw new Error(`Microsoft 365 couldn't find the mailbox ${from}. Check NOTIFY_EMAIL_FROM.`);
      if (!res.ok) throw new Error(`Microsoft 365 returned HTTP ${res.status}: ${redact(await res.text().catch(() => ""))}`);
    },
  };
}

export function smtpProvider(): NotificationProvider | undefined {
  const host = env("SMTP_HOST");
  const from = env("NOTIFY_EMAIL_FROM");
  if (!host || !from) return undefined;
  let transport: Promise<{ sendMail: (o: Record<string, unknown>) => Promise<unknown> }> | undefined;
  return {
    channel: "email",
    name: "smtp",
    async send(to, m) {
      transport ??= import("nodemailer").then((nm) =>
        nm.createTransport({
          host,
          port: Number(env("SMTP_PORT") ?? 587),
          secure: Number(env("SMTP_PORT") ?? 587) === 465,
          requireTLS: Number(env("SMTP_PORT") ?? 587) !== 465,
          auth: env("SMTP_USER") ? { user: env("SMTP_USER")!, pass: env("SMTP_PASSWORD") ?? "" } : undefined,
        }),
      );
      const { html, text } = emailFor(to, m);
      await (await transport).sendMail({ from: { name: fromName(), address: from }, to: to.email, subject: m.title, text, html, attachments: m.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })) });
    },
  };
}

/** SendGrid v3 Mail Send API. */
export function sendgridProvider(fetchImpl: typeof fetch = fetch): NotificationProvider | undefined {
  const key = env("SENDGRID_API_KEY");
  const from = env("NOTIFY_EMAIL_FROM");
  if (!key || !from) return undefined;
  return {
    channel: "email",
    name: "sendgrid",
    async send(to, m) {
      const res = await fetchWithRetry(
        "https://api.sendgrid.com/v3/mail/send",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ personalizations: [{ to: [{ email: to.email, name: to.displayName }] }], from: { email: from, name: fromName() }, subject: m.title, content: [{ type: "text/plain", value: emailFor(to, m).text }, { type: "text/html", value: emailFor(to, m).html }], ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ content: a.content.toString("base64"), filename: a.filename, type: a.contentType, disposition: "attachment" })) } : {}) }),
        },
        { retries: 2, retryServerErrors: false, fetchImpl },
      );
      if (!res.ok) throw new Error(`SendGrid returned HTTP ${res.status}: ${redact(await res.text().catch(() => ""))}`);
    },
  };
}

/** Twilio Programmable Messaging (Messages resource). */
export function twilioProvider(fetchImpl: typeof fetch = fetch): NotificationProvider | undefined {
  const sid = env("TWILIO_ACCOUNT_SID");
  const token = env("TWILIO_AUTH_TOKEN");
  const fromNumber = env("TWILIO_FROM_NUMBER");
  const service = env("TWILIO_MESSAGING_SERVICE_SID");
  if (!sid || !token || (!fromNumber && !service)) return undefined;
  return {
    channel: "sms",
    name: "twilio",
    async send(to, m) {
      if (!to.mobilePhone) throw new Error("No mobile number on file.");
      const body = new URLSearchParams({ To: to.mobilePhone, Body: smsText(m), ...(service ? { MessagingServiceSid: service } : { From: fromNumber! }) });
      const res = await fetchWithRetry(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
        { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body },
        { retries: 2, retryServerErrors: false, fetchImpl },
      );
      if (!res.ok) throw new Error(`Twilio returned HTTP ${res.status}: ${redact(await res.text().catch(() => ""))}`);
    },
  };
}

/**
 * RingCentral (verified from developers.ringcentral.com, 2026-12-10):
 *   Sign-in   POST {server}/restapi/oauth/token, Basic base64(clientId:clientSecret), form
 *             grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer & assertion=<JWT>; access token
 *             ~2 h (expires_in). A JWT can simply be presented again, so no refresh token is kept.
 *   Numbers   GET /restapi/v1.0/account/~/extension/~/phone-number: records[].phoneNumber + features
 *             ("A2PSmsSender" = High Volume SMS number, "SmsSender" = regular business SMS).
 *   Send      High Volume: POST /restapi/v1.0/account/~/a2p-sms/batches {from, text, messages:[{to:[n]}]}
 *             (RingCentral blocks numbers that replied STOP). Regular: POST
 *             /restapi/v1.0/account/~/extension/~/sms {from:{phoneNumber}, to:[{phoneNumber}], text}.
 *   Texts can only go from a number owned by the JWT's user (or assigned to it in the Admin Portal), and
 *   US local numbers only send once the 10DLC brand + campaign registration is approved.
 *   The app (Developer Console, "REST API App", JWT auth flow, private) needs the SMS permission
 *   (High Volume numbers: A2P SMS) and ReadAccounts.
 */
export function ringcentralProvider(fetchImpl: typeof fetch = fetch): NotificationProvider | undefined {
  const clientId = env("RINGCENTRAL_CLIENT_ID");
  const secret = env("RINGCENTRAL_CLIENT_SECRET");
  const jwt = env("RINGCENTRAL_JWT");
  if (!clientId || !secret || !jwt) return undefined;
  const server = (env("RINGCENTRAL_SERVER") ?? "https://platform.ringcentral.com").replace(/\/+$/, "");
  const wanted = env("RINGCENTRAL_FROM_NUMBER");
  let token: { value: string; until: number } | undefined;
  let sender: { number: string; highVolume: boolean } | undefined;
  const getToken = async () => {
    if (token && token.until > Date.now()) return token.value;
    const res = await fetchWithRetry(
      `${server}/restapi/oauth/token`,
      {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
      },
      { retries: 2, fetchImpl },
    );
    if (res.status === 400 || res.status === 401) throw new Error("RingCentral refused Shift HQ's sign-in. Check RINGCENTRAL_CLIENT_ID, RINGCENTRAL_CLIENT_SECRET and RINGCENTRAL_JWT, and that the app uses the JWT auth flow.");
    if (!res.ok) throw new Error(`RingCentral sign-in failed (HTTP ${res.status}).`);
    const j = (await res.json()) as { access_token: string; expires_in?: number };
    token = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 300) * 1000 };
    return token.value;
  };
  const api = async (path: string, init: RequestInit = {}) => {
    const call = async () =>
      fetchWithRetry(`${server}${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await getToken()}`, Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) } }, { retries: 2, retryServerErrors: init.method !== "POST", retryNetworkErrors: init.method !== "POST", fetchImpl });
    let res = await call();
    if (res.status === 401) {
      token = undefined;
      res = await call();
    }
    return res;
  };
  const getSender = async () => {
    if (sender) return sender;
    const res = await api("/restapi/v1.0/account/~/extension/~/phone-number?perPage=1000");
    if (!res.ok) throw new Error(`RingCentral wouldn't list the phone numbers (HTTP ${res.status}). The app needs the ReadAccounts permission.`);
    const j = (await res.json()) as { records?: { phoneNumber?: string; features?: string[] }[] };
    const nums = (j.records ?? []).filter((r) => r.phoneNumber);
    const digits = (n: string) => n.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    const pool = wanted ? nums.filter((r) => digits(r.phoneNumber!) === digits(wanted)) : nums;
    const hv = pool.find((r) => r.features?.includes("A2PSmsSender"));
    const reg = pool.find((r) => r.features?.includes("SmsSender"));
    const pick = hv ?? reg;
    if (!pick) {
      throw new Error(
        wanted && !pool.length
          ? `The RingCentral user that the JWT belongs to doesn't have the number ${wanted}. Assign it to that user in the RingCentral Admin Portal (or change RINGCENTRAL_FROM_NUMBER).`
          : "None of the RingCentral user's phone numbers can send texts yet. Texting is switched on per number once the business (10DLC) registration is approved, or by assigning an SMS number to this user in the Admin Portal.",
      );
    }
    sender = { number: pick.phoneNumber!, highVolume: !!hv };
    return sender;
  };
  return {
    channel: "sms",
    name: "ringcentral",
    async send(to, m) {
      if (!to.mobilePhone) throw new Error("No mobile number on file.");
      const from = await getSender();
      const text = smsText(m);
      const res = from.highVolume
        ? await api("/restapi/v1.0/account/~/a2p-sms/batches", { method: "POST", body: JSON.stringify({ from: from.number, text, messages: [{ to: [to.mobilePhone] }] }) })
        : await api("/restapi/v1.0/account/~/extension/~/sms", { method: "POST", body: JSON.stringify({ from: { phoneNumber: from.number }, to: [{ phoneNumber: to.mobilePhone }], text }) });
      if (res.status === 403) throw new Error(`RingCentral says Shift HQ isn't allowed to text from ${from.number}. The app needs the ${from.highVolume ? "A2P SMS" : "SMS"} permission, and the number must be approved for texting.`);
      if (!res.ok) throw new Error(`RingCentral returned HTTP ${res.status}: ${redact(await res.text().catch(() => ""))}`);
    },
  };
}

/** Short, single-segment-friendly text with the opt-out reminder. */
export function smsText(m: OutgoingMessage) {
  const core = `Shift HQ: ${m.title}. ${m.body}`.replace(/\s+/g, " ").trim();
  const tail = ` ${m.link} Reply STOP to opt out.`;
  const max = 300 - tail.length;
  return (core.length > max ? `${core.slice(0, max - 1)}…` : core) + tail;
}

/** The provider configured for a channel, if any. */
export function providerFromEnv(channel: ExternalChannel): NotificationProvider | undefined {
  const kind = env(`NOTIFY_${channel.toUpperCase()}_PROVIDER`);
  if (!kind) return undefined;
  if (kind === "log") return process.env.APP_ENV === "production" ? undefined : logProvider(channel);
  if (channel === "email" && kind === "microsoft365") return microsoft365Provider();
  if (channel === "email" && kind === "smtp") return smtpProvider();
  if (channel === "email" && kind === "sendgrid") return sendgridProvider();
  if (channel === "sms" && kind === "twilio") return twilioProvider();
  if (channel === "sms" && kind === "ringcentral") return ringcentralProvider();
  log.warn("notification.unknown_provider", { channel, kind });
  return undefined;
}
