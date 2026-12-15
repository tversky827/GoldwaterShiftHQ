import { LegalPage, legalCompanyName, legalContactEmail } from "../legal/legal-page";

export const metadata = { title: "Text message terms" };
export const dynamic = "force-dynamic";

/** Public SMS program terms (needed for carrier / toll-free verification). */
export default async function SmsTermsPage() {
  const company = await legalCompanyName();
  const contact = legalContactEmail();
  return (
    <LegalPage title="Text message terms" updated="December 15, 2026">
      <p>
        These terms cover text messages (SMS) sent by Shift HQ, the staff scheduling system used by {company} and its facilities. Shift HQ texts are for employees of {company} only.
      </p>

      <h2>What you'll receive</h2>
      <p>Urgent work-related messages about your shifts, for example:</p>
      <ul>
        <li>A shift that needs coverage at a building where you work</li>
        <li>An open shift you were on the waitlist for</li>
        <li>A decision on a shift you asked to pick up</li>
        <li>A change to your assignment</li>
      </ul>
      <p>We never send marketing or promotional messages. Message frequency varies with staffing needs.</p>

      <h2>How you sign up</h2>
      <p>
        Texts are off unless you turn them on yourself. In Shift HQ, open <strong>Profile → Notifications</strong> (or <strong>Settings → My notifications</strong>), tick “Text messages for urgent shift updates”, enter your mobile number and save. Saving shows and records your agreement to these terms. Signing up is optional and is not a condition of employment.
      </p>

      <h2>How to stop</h2>
      <p>
        Reply <strong>STOP</strong> to any message to stop all texts. You'll get one message confirming you've been unsubscribed. You can also untick text messages in Shift HQ at any time. To start again, reply <strong>START</strong> or turn texts back on in Shift HQ.
      </p>

      <h2>Help</h2>
      <p>
        Reply <strong>HELP</strong> to any message for help, or ask your scheduler or administrator{contact ? <> or email <a className="underline" href={`mailto:${contact}`}>{contact}</a></> : null}.
      </p>

      <h2>Costs and carriers</h2>
      <p>
        Message and data rates may apply, depending on your mobile plan. Carriers are not liable for delayed or undelivered messages. Texts are a convenience: every message is also shown in the Shift HQ app, so check the app if you think you missed one.
      </p>

      <h2>Privacy</h2>
      <p>
        We use your mobile number only to send these work messages. No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. Text messaging opt-in data and consent will not be shared with any third parties. See our <a className="underline" href="/privacy">privacy policy</a>.
      </p>
    </LegalPage>
  );
}
