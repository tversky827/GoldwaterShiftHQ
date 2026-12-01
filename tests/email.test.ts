import { afterEach, describe, expect, it } from "vitest";
import { renderEmail } from "@/server/email-template";
import { microsoft365Provider, providerFromEnv } from "@/server/notify-providers";

const ENV = ["EMAIL_GRAPH_TENANT_ID", "EMAIL_GRAPH_CLIENT_ID", "EMAIL_GRAPH_CLIENT_SECRET", "NOTIFY_EMAIL_FROM", "NOTIFY_EMAIL_PROVIDER", "CENSUS_GRAPH_TENANT_ID", "CENSUS_GRAPH_CLIENT_ID", "CENSUS_GRAPH_CLIENT_SECRET"];
afterEach(() => ENV.forEach((k) => delete process.env[k]));
const setGraphEnv = () => Object.assign(process.env, { EMAIL_GRAPH_TENANT_ID: "tenant-1", EMAIL_GRAPH_CLIENT_ID: "client-1", EMAIL_GRAPH_CLIENT_SECRET: "s3cret", NOTIFY_EMAIL_FROM: "shifts@example.org" });
const to = { userId: "u1", email: "pat@example.org", displayName: "Pat Lee", mobilePhone: null };
const msg = { title: "Shift approved", body: "You're on CNA at Maple Grove, Wed 7:00 AM.", link: "https://app.example/app/schedule" };

describe("branded email", () => {
  it("renders the greeting, title, body, button and link, with a plain-text alternative", () => {
    const { html, text } = renderEmail({ firstName: "Pat", ...msg, ctaLabel: "See my schedule" });
    expect(html).toContain("Hi Pat,");
    expect(html).toContain("Shift approved");
    expect(html).toContain("See my schedule");
    expect(html).toContain('href="https://app.example/app/schedule"');
    expect(html).toContain("/brand/email-logo.png");
    expect(text).toContain("See my schedule: https://app.example/app/schedule");
  });

  it("escapes names and content so nothing can inject markup", () => {
    const { html } = renderEmail({ firstName: "<b>Pat</b>", title: "A & B", body: "<script>x</script>", link: "https://a.example/?q=\"x\"" });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Pat</b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("A &amp; B");
  });
});

describe("Microsoft 365 email (Graph sendMail)", () => {
  it("is off until tenant, client, secret and sender are all set", () => {
    expect(microsoft365Provider()).toBeUndefined();
    setGraphEnv();
    process.env.NOTIFY_EMAIL_PROVIDER = "microsoft365";
    expect(providerFromEnv("email")?.name).toBe("microsoft365");
  });

  it("can reuse the census app registration's IDs", () => {
    Object.assign(process.env, { CENSUS_GRAPH_TENANT_ID: "t", CENSUS_GRAPH_CLIENT_ID: "c", CENSUS_GRAPH_CLIENT_SECRET: "s", NOTIFY_EMAIL_FROM: "shifts@example.org" });
    expect(microsoft365Provider()?.name).toBe("microsoft365");
  });

  it("signs in once with client credentials and sends HTML as the sender mailbox", async () => {
    setGraphEnv();
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    const p = microsoft365Provider(fake)!;
    await p.send(to, msg);
    await p.send(to, msg);
    expect(calls.filter((c) => c.url.includes("login.microsoftonline.com"))).toHaveLength(1);
    const token = calls[0];
    expect(token.url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
    expect(String(token.init.body)).toContain("grant_type=client_credentials");
    expect(String(token.init.body)).toContain("scope=https%3A%2F%2Fgraph.microsoft.com%2F.default");
    const send = calls[1];
    expect(send.url).toBe("https://graph.microsoft.com/v1.0/users/shifts%40example.org/sendMail");
    expect((send.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const body = JSON.parse(String(send.init.body));
    expect(body.message.subject).toBe("Shift approved");
    expect(body.message.body.contentType).toBe("HTML");
    expect(body.message.body.content).toContain("Hi Pat,");
    expect(body.message.toRecipients[0].emailAddress.address).toBe("pat@example.org");
    expect(body.saveToSentItems).toBe(false);
  });

  it("explains a missing permission in plain English and never echoes the secret", async () => {
    setGraphEnv();
    const fake = (async (url: string) => (url.includes("login") ? new Response(JSON.stringify({ access_token: "tok" }), { status: 200 }) : new Response("denied", { status: 403 }))) as unknown as typeof fetch;
    const err = await microsoft365Provider(fake)!.send(to, msg).catch((e: Error) => e);
    expect((err as Error).message).toContain("Mail.Send");
    expect((err as Error).message).not.toContain("s3cret");
    const badLogin = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const err2 = await microsoft365Provider(badLogin)!.send(to, msg).catch((e: Error) => e);
    expect((err2 as Error).message).toContain("refused");
  });
});
