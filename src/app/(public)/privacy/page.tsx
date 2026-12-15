import { LegalPage, legalCompanyName, legalContactEmail } from "../legal/legal-page";

export const metadata = { title: "Privacy policy" };
export const dynamic = "force-dynamic";

/** Public privacy policy for Shift HQ (employee scheduling system). */
export default async function PrivacyPage() {
  const company = await legalCompanyName();
  const contact = legalContactEmail();
  return (
    <LegalPage title="Privacy policy" updated="December 15, 2026">
      <p>
        Shift HQ is the staff scheduling system used by {company} (“we”) for its employees. This policy explains what information Shift HQ holds, why, and how it is protected.
      </p>

      <h2>Information we hold</h2>
      <ul>
        <li>Work details from our payroll and timekeeping systems: name, employee number, job title, building, department, employment status and clock-in/out times</li>
        <li>Your schedule, availability, shift pick-ups and requests</li>
        <li>Contact details: your work email and, only if you add it, your mobile number</li>
        <li>Your notification choices, including when you agreed to receive text messages</li>
        <li>A record of actions taken in Shift HQ (for security and auditing)</li>
      </ul>

      <h2>How we use it</h2>
      <p>
        Only to run staffing at our facilities: building schedules, filling open shifts, sending you work notifications, and staffing reports for management. We do not sell personal information and do not use it for advertising.
      </p>

      <h2>Text messages</h2>
      <p>
        If you turn on text messages, your mobile number is used only to send urgent shift messages (see our <a className="underline" href="/sms-terms">text message terms</a>). No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. Text messaging opt-in data and consent will not be shared with any third parties. Reply STOP to any text, or turn texts off in Shift HQ, to stop them.
      </p>

      <h2>Who we share it with</h2>
      <p>
        Only service providers that help run Shift HQ (for example our hosting provider and the companies that deliver our email and text messages), and only as needed to provide that service. We may also disclose information when required by law.
      </p>

      <h2>Security</h2>
      <p>
        Information is encrypted in transit, access is limited by role (for example, pay information is visible only to corporate administrators), and changes are recorded in an audit log.
      </p>

      <h2>Keeping and correcting information</h2>
      <p>
        We keep information for as long as needed for staffing and our legal record-keeping obligations. You can update your mobile number and notification choices in Shift HQ at any time. For other corrections, contact your administrator or Human Resources{contact ? <> or email <a className="underline" href={`mailto:${contact}`}>{contact}</a></> : null}.
      </p>
    </LegalPage>
  );
}
