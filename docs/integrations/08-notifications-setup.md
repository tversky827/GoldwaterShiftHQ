# Guide 08: Email and text-message notifications

Shift HQ always shows notifications **inside the app**. You can also turn on **email**, **text messages**, or **both**. Each is optional, and you can add one now and the other later.

| | What it's used for | What you need |
|---|---|---|
| **Email** | Everything: new open shifts, decisions, swaps, callouts | **Option A:** a mailbox you already have (for example Microsoft 365), or **Option B:** a SendGrid account |
| **Text messages** | Only urgent things: a shift that needs coverage, a waitlist spot opening, approvals and swaps | A Twilio account and a sending number |

Each person chooses for themselves in **Profile → Notifications** (employees) or **Settings → My notifications** (staff). Texts go **only** to people who type in their mobile number and agree to receive them; that consent is recorded with the date. Anyone can reply **STOP** to opt out.

**Never paste passwords or keys into chat.** You'll put them in the app's secure settings (`.env.local` on your computer, or the hosting service's "Environment Variables" page), the same way as for Paycor ([Guide 05](05-secure-credentials.md)).

---

## Email, option A (recommended): Microsoft 365

Emails come from a real Goldwater address (e.g. `shifts@goldwatercare.com`), in the Shift HQ design, and invitations are emailed automatically.

Shift HQ sends through **Microsoft Graph** with its own app registration, the same pattern as the census mailbox ([Guide 10](10-census-mailbox.md)). It never needs a mailbox password, and it keeps working now that Microsoft has switched off password-based SMTP sign-in for Exchange Online.

**IT does this (about 15 minutes):**

1. **A shared mailbox to send from** (free, no license): Microsoft 365 admin center → Teams & groups → Shared mailboxes → Add: name `Shift HQ`, address `shifts@goldwatercare.com`. Replies from staff land there, so give someone access to read it.
2. **App registration** at entra.microsoft.com → App registrations → New registration: `Shift HQ email sender`, single tenant, no redirect URI.
   - Copy the **Application (client) ID** and the **Directory (tenant) ID**. These aren't secret.
   - **Certificates & secrets → New client secret**, 24 months. Type the Value straight into the hosting settings. Never email it or paste it into chat.
   - **API permissions → Microsoft Graph → Application permissions → `Mail.Send` → Grant admin consent.**
3. **Limit it to that one mailbox** (Exchange Online PowerShell):

   ```powershell
   New-ApplicationAccessPolicy -AppId <client ID> -PolicyScopeGroupId shifts@goldwatercare.com -AccessRight RestrictAccess -Description "Shift HQ: send as shifts@ only"
   Test-ApplicationAccessPolicy -AppId <client ID> -Identity shifts@goldwatercare.com   # Granted
   ```

   **Simplest option (Goldwater's choice is open):** send from the census mailbox `shifthq-census@goldwatercare.com` and reuse the census app registration. IT only adds the `Mail.Send` application permission (plus admin consent) to that app, because its access policy already covers that mailbox. Then leave the `EMAIL_GRAPH_*` settings empty and set `NOTIFY_EMAIL_FROM=shifthq-census@goldwatercare.com`. Ask IT to set that mailbox's display name to **Shift HQ**, because that's the name people see in their inbox. Census pickup ignores replies, since it only reads mail from the census sender.

   (IT can instead add `Mail.Send` to the census app and cover both mailboxes with one mail-enabled security group in the policy. Shift HQ accepts either.)

**Then in the hosting settings:**

| Setting | Value |
|---|---|
| `NOTIFY_EMAIL_PROVIDER` | `microsoft365` |
| `NOTIFY_EMAIL_FROM` | `shifts@goldwatercare.com` |
| `EMAIL_GRAPH_TENANT_ID` | Directory (tenant) ID |
| `EMAIL_GRAPH_CLIENT_ID` | Application (client) ID |
| `EMAIL_GRAPH_CLIENT_SECRET` | the secret (**secret**) |

(If the three `EMAIL_GRAPH_*` settings are left empty, Shift HQ uses the census app's `CENSUS_GRAPH_*` ones.)

**Check:** Settings → Integrations → **Email** shows "On". Click **Send me a test email**.

## Email, option A2: any SMTP mailbox

For a mail server that still accepts a username and password: `NOTIFY_EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASSWORD` (secret), `NOTIFY_EMAIL_FROM`.

## Email, option B: SendGrid

Good if IT would rather not open SMTP on a mailbox, or you expect a lot of email.

1. Sign up at sendgrid.com. Under **Settings → Sender Authentication**, verify the address or domain you'll send from (SendGrid walks you through it; IT may need to add a few DNS records).
2. Under **Settings → API Keys**, create a key with **Mail Send** permission only. Copy it straight into secure settings.
3. Settings: `NOTIFY_EMAIL_PROVIDER=sendgrid`, `SENDGRID_API_KEY=<the key>`, `NOTIFY_EMAIL_FROM=<the verified address>`.

## Text messages, option A (recommended for Goldwater): RingCentral

Goldwater already has RingCentral, so Shift HQ can send texts through it. Checked against RingCentral's developer documentation on 2026-12-10.

**1. Get a number that can text (RingCentral admin).**
- Carriers only deliver business texts from a US local number after the business is **registered (10DLC: brand + campaign)**. In the RingCentral Admin Portal, look for the SMS / "Business SMS registration" (TCR) section and check whether Goldwater's brand and a campaign are **approved**. If not, submit them. Pick use cases like "Account notification" / "Customer care" and describe it as: *shift alerts and open-shift offers sent to employees who opted in in the Shift HQ app; reply STOP to opt out.* Approval can take days to a few weeks.
- Use a **dedicated number** for Shift HQ (Phone System → All Numbers → + Add Number), linked to the approved campaign. Assign it to **one user** in RingCentral, for example a "Shift HQ" user. Only the number's assigned user can text from it.
- Optional: for higher volumes, RingCentral's **High Volume SMS** (separate enrolment). Shift HQ detects such a number by itself.

**2. Create the app (RingCentral Developer Console, developers.ringcentral.com, signed in as a RingCentral admin/developer).**
- Console → Apps → **Create App** → **REST API App**.
- Auth: **JWT auth flow**.
- Permissions: **SMS** and **ReadAccounts** (for a High Volume number: also **A2P SMS**).
- Security: **private** (only callable with credentials from Goldwater's own RingCentral account).
- Note the **Client ID** and **Client Secret**.
- Sign in to the Developer Console **as the user who owns the texting number**, and create a **JWT credential** (Credentials → Create JWT), limited to this app.

**3. Put the values in Render (never in chat or email).** Render → shifthq-sandbox → Environment:
- `NOTIFY_SMS_PROVIDER` = `ringcentral`
- `RINGCENTRAL_CLIENT_ID`, `RINGCENTRAL_CLIENT_SECRET`, `RINGCENTRAL_JWT`: from step 2
- `RINGCENTRAL_FROM_NUMBER`: the dedicated number, e.g. `+18155550100`. Optional: if you leave it out, Shift HQ uses the user's first number that can text.

**4. Test.** Add your own mobile number in Settings → My notifications (tick "Text messages"). Then go to Settings → Integrations → Text messages → **Send me a test text**. If something is wrong, the error message says what (sign-in, permission, or a number that can't text yet).

People get texts only for urgent alerts, and only after they add their own number and agree to texts. RingCentral (High Volume) also blocks anyone who replies STOP.

## Text messages, option B: Twilio

1. Sign up at twilio.com and buy a phone number with SMS (or create a **Messaging Service**).
2. **US business texting must be registered** ("A2P 10DLC" registration, done inside Twilio's console under Messaging → Regulatory Compliance). It asks for your company details and a sample message; approval usually takes a few days to a couple of weeks. Texts may be blocked by carriers until it's approved. For the sample message you can use: *"Shift HQ: Urgent: shift needs coverage. CNA at Maple Grove, Thu 7:00 AM. Tap Pick Up to claim it. Reply STOP to opt out."* For how people opt in, describe: *"Employees enter their mobile number and tick a consent box in the Shift HQ app's Profile → Notifications screen."*
3. From the Twilio console's home page, copy the **Account SID** and **Auth Token** into secure settings, plus the sending number:

   | Setting | Value |
   |---|---|
   | `NOTIFY_SMS_PROVIDER` | `twilio` |
   | `TWILIO_ACCOUNT_SID` | starts with `AC` |
   | `TWILIO_AUTH_TOKEN` | secret |
   | `TWILIO_FROM_NUMBER` | e.g. `+15555550123` (or set `TWILIO_MESSAGING_SERVICE_SID` instead) |

**Check:** run `npm run check-config`. Under **Notifications** it shows which channels are on and whether each setting is "set" or "EMPTY", never the values.

---

## How sending works (behind the scenes)
- Messages are queued and sent in the background within a couple of minutes, while people are using the app, and by the scheduled job when it's available.
- Each message is sent at most once. If a provider refuses one (wrong password, blocked number), it's marked **failed** with the reason, and nothing else is affected.
- In-app notifications never depend on email or texts working.
