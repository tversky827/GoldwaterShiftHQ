import { afterEach, describe, expect, it, vi } from "vitest";
import { ringcentralProvider } from "@/server/notify-providers";

const to = { userId: "u1", email: "a@b.test", displayName: "A", mobilePhone: "+15555550123" };
const msg = { title: "Open shift", body: "CNA AM tomorrow", link: "https://shifts.example/app" };
type Call = { url: string; init: RequestInit };

function fake(features: string[][], numbers = ["+15555550100", "+15555550199"]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/restapi/oauth/token")) return Response.json({ access_token: "tok", expires_in: 7199 });
    if (url.includes("/phone-number")) return Response.json({ records: numbers.map((n, i) => ({ phoneNumber: n, features: features[i] ?? [] })) });
    return Response.json({ id: "1" });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("RingCentral texts", () => {
  afterEach(() => vi.unstubAllEnvs());
  const creds = () => {
    vi.stubEnv("RINGCENTRAL_CLIENT_ID", "cid");
    vi.stubEnv("RINGCENTRAL_CLIENT_SECRET", "sec");
    vi.stubEnv("RINGCENTRAL_JWT", "jwt-value");
  };

  it("is off until all three credentials are set", () => {
    vi.stubEnv("RINGCENTRAL_CLIENT_ID", "cid");
    expect(ringcentralProvider()).toBeUndefined();
  });

  it("signs in with the JWT, then sends from the user's texting number", async () => {
    creds();
    const { f, calls } = fake([["CallerId"], ["CallerId", "SmsSender"]]);
    const p = ringcentralProvider(f)!;
    await p.send(to, msg);
    await p.send(to, msg);
    const tokenCall = calls.find((c) => c.url === "https://platform.ringcentral.com/restapi/oauth/token")!;
    expect((tokenCall.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("cid:sec").toString("base64")}`);
    expect(String(tokenCall.init.body)).toBe("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=jwt-value");
    expect(calls.filter((c) => c.url.endsWith("/oauth/token"))).toHaveLength(1); // token reused
    expect(calls.filter((c) => c.url.includes("/phone-number"))).toHaveLength(1); // number looked up once
    const sends = calls.filter((c) => c.url.endsWith("/restapi/v1.0/account/~/extension/~/sms"));
    expect(sends).toHaveLength(2);
    const body = JSON.parse(String(sends[0].init.body));
    expect(body.from).toEqual({ phoneNumber: "+15555550199" });
    expect(body.to).toEqual([{ phoneNumber: "+15555550123" }]);
    expect(body.text).toMatch(/^Shift HQ: Open shift\. .*Reply STOP to opt out\.$/);
    expect((sends[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("uses High Volume SMS when the number is set up for it", async () => {
    creds();
    vi.stubEnv("RINGCENTRAL_FROM_NUMBER", "(555) 555-0100");
    const { f, calls } = fake([["A2PSmsSender"], ["SmsSender"]]);
    await ringcentralProvider(f)!.send(to, msg);
    const send = calls.find((c) => c.url.endsWith("/restapi/v1.0/account/~/a2p-sms/batches"))!;
    const body = JSON.parse(String(send.init.body));
    expect(body.from).toBe("+15555550100");
    expect(body.messages).toEqual([{ to: ["+15555550123"] }]);
  });

  it("explains when no number can text yet", async () => {
    creds();
    const { f } = fake([["CallerId"], ["CallerId"]]);
    await expect(ringcentralProvider(f)!.send(to, msg)).rejects.toThrow(/registration is approved/);
  });
});
