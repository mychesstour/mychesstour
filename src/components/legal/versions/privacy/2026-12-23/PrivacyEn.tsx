import type { LegalContentProps } from "@/components/legal/shared";

export default function PrivacyEn({ variant }: LegalContentProps) {
  const Heading = variant === "page" ? "h2" : "h3";
  return (
    <>
      <p>
        MY Chess Tour (&quot;MCT&quot;, &quot;we&quot;, &quot;us&quot;, or
        &quot;our&quot;) is committed to protecting your personal data in
        accordance with the{" "}
        <strong>Personal Data Protection Act 2010 (PDPA)</strong> of Malaysia.
        This Privacy Policy explains what data we collect, how we use it, and
        your rights.
      </p>

      <section>
        <Heading>1. Data We Collect</Heading>
        <p className="legal-label">Account Data</p>
        <ul>
          <li>First name, last name</li>
          <li>Email address</li>
          <li>Profile avatar</li>
        </ul>

        <p className="legal-label">Player Profile Data</p>
        <ul>
          <li>Nationality</li>
          <li>FIDE ID and MCF ID</li>
          <li>
            Date of birth, gender — collected for age-category eligibility and
            FIDE registration. We ask for your date of birth when you sign up,
            to confirm you are 18 or over
          </li>
          <li>
            OKU (disability) status — collected to facilitate accessibility
            requirements at events and for OKU categories and prizes
          </li>
        </ul>

        <p className="legal-label">Guardian and Helper Data</p>
        <ul>
          <li>
            Who acts for whom, your relationship (for example parent or carer),
            and the basis you act on: parent or legal guardian of a child,
            helper authorised by an adult player, or legally appointed guardian
          </li>
          <li>
            How an adult player&apos;s authorisation was given, and when you
            accepted our Terms for the person you act for
          </li>
          <li>
            The registrations you made and the payments you made for someone
            else
          </li>
        </ul>

        <p className="legal-label">
          Financial Data (collected only for prize payout purposes)
        </p>
        <ul>
          <li>Bank account number</li>
          <li>Bank account holder name</li>
          <li>Bank name</li>
        </ul>

        <p className="legal-label">
          Business Verification Data (organisers only)
        </p>
        <ul>
          <li>
            SSM or ROS registration documents, and supporting evidence of the
            organisation&apos;s standing
          </li>
          <li>Registered business address and contact details</li>
          <li>
            Name and role of the authorised representative accepting the
            Organizer Agreement
          </li>
          <li>Bank account details used to receive tournament payouts</li>
        </ul>

        <p className="legal-label">Tournament &amp; Registration Data</p>
        <ul>
          <li>Tournament registration records</li>
          <li>Payment records (amounts, dates, transaction IDs)</li>
        </ul>
      </section>

      <section>
        <Heading>2. Sensitive Personal Data and Separate Consent</Heading>
        <p>
          Some personal data needs more than your agreement to this policy.
          Health data (your OKU card and the disability status it proves) and
          financial data (your bank details) are each collected only with their
          own explicit consent: a separate checkbox, shown when you give us that
          data, never pre-ticked and never combined with accepting these terms.
          We record when you consented and to which wording. The table below
          lists the data that needs this kind of care, and which of it needs
          your separate consent:
        </p>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Data Field</th>
                <th>Separate Consent</th>
                <th>Reason for Collection</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>OKU (disability) status and OKU card</td>
                <td>Required</td>
                <td>
                  Health data. Used for event accessibility, FIDE Special Needs
                  registration, and OKU categories and special prizes. Your card
                  is seen only by our reviewers. Whether you are verified OKU is
                  shared with the organisers of tournaments you enter, but never
                  your card or the outcome of a pending or rejected application
                </td>
              </tr>
              <tr>
                <td>Bank details (bank, account holder, account number)</td>
                <td>Required</td>
                <td>
                  Financial data. Used to pay you prizes distributed through MY
                  Chess Tour, and shared with CHIP, our payment processor, to
                  verify the account and make the transfer. Never shared with
                  organisers
                </td>
              </tr>
              <tr>
                <td>Date of birth</td>
                <td>Not required</td>
                <td>
                  Confirming you are 18 or over at signup; age-category
                  eligibility; identity verification; shared with the organisers
                  of tournaments you enter
                </td>
              </tr>
              <tr>
                <td>Gender</td>
                <td>Not required</td>
                <td>
                  Gender-restricted event categories (e.g. Women&apos;s Open);
                  shared with the organisers of tournaments you enter
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          You can withdraw either separate consent at any time in Settings.
          Withdrawing consent for your health data deletes your OKU card and
          removes your OKU verification. Removing your bank details withdraws
          consent for your financial data and deletes them, except that for an
          account a prize was sent to we keep the bank, account holder name and
          last 4 digits of the account number as part of the payment record, as
          described under Data Retention. Your date of birth is used as
          described above from when you sign up, and your gender once you add it
          to your profile.
        </p>

        <p className="legal-label">Data You Give Us About Someone Else</p>
        <p>
          A guardian or helper may give us another person&apos;s data, such as
          their date of birth, disability status or OKU card. By doing so, they
          confirm that they have the authority to provide it: as the parent or
          legal guardian of a child, as a helper the player has authorised, or
          as someone legally appointed to act for an adult who lacks capacity.
          The separate consent for an OKU card is given by the person with that
          authority. It is recorded and can be withdrawn in the same way as your
          own.
        </p>

        <p className="legal-label">Children&apos;s Data</p>
        <p>
          A child under 18 cannot hold their own account and has no login of
          their own. Their parent or legal guardian adds them as a dependent,
          provides their data, and gives any separate consent for them. The
          parent or legal guardian also exercises the child&apos;s rights under
          the PDPA, including access, correction and deletion. We collect only
          what tournament entry needs, and share a child&apos;s data only as
          described under Sharing of Data, as for any player. A prize a child
          wins is paid to their parent or legal guardian.
        </p>
      </section>

      <section>
        <Heading>3. How We Use Your Data</Heading>
        <ul>
          <li>To create and manage your MCT account.</li>
          <li>To register you for tournaments and verify eligibility.</li>
          <li>To submit ratings to FIDE and MCF on your behalf.</li>
          <li>To process prize payouts via bank transfer.</li>
          <li>
            To send you tournament updates, results, and important
            notifications.
          </li>
          <li>To comply with legal obligations under Malaysian law.</li>
        </ul>
        <p>
          We do not sell, rent, or trade your personal data to third parties for
          marketing purposes.
        </p>
      </section>

      <section>
        <Heading>4. Data Retention</Heading>
        <p>We retain your data only as long as necessary:</p>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Data Type</th>
                <th>Retention Period</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Personal profile data</td>
                <td>30 days after account deletion request</td>
              </tr>
              <tr>
                <td>Public player profile</td>
                <td>
                  If you have a FIDE ID or a national rating ID, your name,
                  gender, nationality and those IDs stay public after your
                  account is deleted, as FIDE and the national federation
                  already publish them. If you have neither, the whole profile
                  is deleted with your account
                </td>
              </tr>
              <tr>
                <td>Financial / payment records</td>
                <td>
                  At least 7 years from transaction date (Income Tax Act
                  requirement)
                </td>
              </tr>
              <tr>
                <td>Tournament results, pairings and registration records</td>
                <td>
                  Kept indefinitely. After account deletion they show your name
                  only if your public player profile stays
                </td>
              </tr>
              <tr>
                <td>Audit and change-history records</td>
                <td>
                  1 year, then deleted. When an account is deleted, its change
                  history is deleted with it, except the history of payments and
                  other money records and of confirmed registrations, which
                  stays for the rest of its year with personal fields anonymised
                </td>
              </tr>
              <tr>
                <td>Error reports, recordings and timing data (Sentry)</td>
                <td>30 days, then deleted automatically</td>
              </tr>
              <tr>
                <td>Usage analytics (PostHog)</td>
                <td>1 year, then deleted automatically</td>
              </tr>
              <tr>
                <td>Business verification documents (organisers)</td>
                <td>
                  6 months after the organisation is deleted (30 days if it
                  never published a tournament), or 30 days after its
                  application is turned down, unless it is sent again. Kept
                  longer only while a payout, claw-back, dispute or legal
                  obligation still needs them
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <Heading>5. Data Security</Heading>
        <p>
          We implement appropriate technical and organisational measures to
          protect your data:
        </p>
        <ul>
          <li>
            All data is encrypted in transit, over secure connections
            (HTTPS/TLS).
          </li>
          <li>
            All data we store, including your bank details and any documents you
            upload, is encrypted at rest in our database and file storage.
          </li>
          <li>
            Once saved, your full bank account number is never shown again: the
            platform and our emails show only its last 4 digits. It is also
            masked in our internal change logs, so no historical copies of it
            are kept there.
          </li>
          <li>
            Access is enforced at the database level by row-level security, so
            one user&apos;s records are not readable by another.
          </li>
          <li>
            Sensitive personal data (OKU status, date of birth, gender) and
            financial data (bank details) are restricted to the specific
            features that need them, and to authorised personnel. Date of birth,
            gender and verified OKU status are also shared with the organisers
            of tournaments you enter, as described under Sharing of Data.
          </li>
          <li>
            OKU cards and verification documents are held in private storage
            that is not publicly reachable, are reviewed only by platform
            administrators, and their storage locations are masked in our
            internal change logs.
          </li>
        </ul>
      </section>

      <section>
        <Heading>6. Your Rights Under PDPA</Heading>
        <p>As a data subject under the PDPA, you have the right to:</p>
        <ul>
          <li>
            <strong>Access</strong> — request a copy of the personal data we
            hold about you.
          </li>
          <li>
            <strong>Correction</strong> — request correction of inaccurate or
            incomplete data.
          </li>
          <li>
            <strong>Withdrawal of consent</strong> — withdraw consent for the
            processing of your health or financial data at any time, in Settings
            or by contacting us. Withdrawing may affect your ability to enter
            OKU categories or receive prizes paid through MY Chess Tour.
          </li>
          <li>
            <strong>Data deletion</strong> — request deletion of your account
            and associated personal data, subject to our retention obligations.
          </li>
        </ul>
        <p>
          To exercise any of these rights, contact us at{" "}
          <strong>privacy@mychesstour.com</strong>.
        </p>
      </section>

      <section>
        <Heading>7. Sharing of Data</Heading>
        <p>
          We may share your data with the following third parties only where
          necessary:
        </p>
        <ul>
          <li>
            <strong>FIDE</strong> — for rating submission and player
            registration.
          </li>
          <li>
            <strong>Malaysian Chess Federation (MCF)</strong> — for MCF-rated
            event registration.
          </li>
          <li>
            <strong>Tournament organisers</strong> — for each tournament you
            enter, its organiser receives your name, title, FIDE and MCF IDs and
            ratings, gender, date of birth, nationality and whether you are
            verified OKU, and can download them as a participant list. They use
            these for pairing, for age, gender and OKU categories and special
            prizes, and for certification. Your OKU card, any pending or
            rejected OKU application, and your contact details are not shared.
          </li>
          <li>
            <strong>CHIP (chip-in.asia)</strong> — our licensed payment
            processor, which receives the details needed to collect entry fees
            and to disburse organiser payouts and prizes, including bank account
            details.
          </li>
          <li>
            <strong>Sentry (sentry.io)</strong> — our error-monitoring service.
            When something goes wrong on the platform, it receives a technical
            report of the error, which may include details from the request that
            failed, such as an account identifier or information you submitted.
            If the error happens in your browser, the report also includes a
            recording of what happened on that page shortly before it: where you
            clicked and which pages you moved between. All text on the page and
            everything you type are hidden in the recording, and images and
            video are left out. For some of the pages you load and the requests
            they make, Sentry also receives timing data: how long each step took
            and which page or service it involved, with sign-in codes and other
            private details removed from the addresses. Sentry&apos;s servers
            are in the United States, so this data is processed outside
            Malaysia. We do not send your IP address or cookies, and reports,
            recordings and timing data are deleted after 30 days.
          </li>
          <li>
            <strong>PostHog (posthog.com)</strong> — our usage-analytics
            service. It receives which pages you visit and what you click on
            them, your browser and device type, and an approximate location
            worked out from your IP address, which PostHog does not store. It
            works without cookies or anything else stored on your device, it is
            not linked to your account, and we remove sign-in codes and other
            private details from page addresses before they are sent.
            PostHog&apos;s servers are in the United States, so this data is
            processed outside Malaysia.
          </li>
        </ul>
        <p>
          Business verification documents are not shared with third parties.
          They are reviewed by platform administrators and disclosed further
          only where the law requires it.
        </p>
      </section>

      <section>
        <Heading>8. Cookies</Heading>
        <p>
          We use session cookies essential for authentication and platform
          functionality, and a cookie that remembers the language you chose. We
          do not use advertising or tracking cookies. Our usage analytics
          (PostHog, section 7) works without cookies or any other storage on
          your device.
        </p>
      </section>

      <section>
        <Heading>9. Changes to This Policy</Heading>
        <p>
          We may update this Privacy Policy from time to time. We will notify
          you of significant changes via email or a platform notice at least 14
          days before they take effect.
        </p>
      </section>

      <section>
        <Heading>10. Language</Heading>
        <p>
          This Privacy Policy is available in English and Bahasa Malaysia. If
          the two versions differ, the English version prevails.
        </p>
      </section>

      <section>
        <Heading>11. Contact Us</Heading>
        <p>
          For privacy-related inquiries or to exercise your PDPA rights, email
          us at <strong>privacy@mychesstour.com</strong>.
        </p>
      </section>
    </>
  );
}
