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
            Identity document (MyKad, MyKid or passport) — its type and its
            number, collected so that each person has one player record. We ask
            for the number only, never a copy of the document, and we keep a
            scrambled form of it and its last 4 digits, never the full number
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
          Health data (your OKU card and the disability status it proves) is
          collected only with its own explicit consent: a separate checkbox,
          shown when you give us that data, never pre-ticked and never combined
          with accepting these terms. We record when you consented and to which
          wording. The table below lists the data that needs this kind of care,
          and which of it needs your separate consent:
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
                  your card or the outcome of a pending or rejected application.
                  It isn&apos;t shown to the public, except that if you win an
                  OKU prize, your name is shown with that prize
                </td>
              </tr>
              <tr>
                <td>Date of birth</td>
                <td>Not required</td>
                <td>
                  Confirming you are 18 or over at signup; age-category
                  eligibility; identity verification; shared with the organisers
                  of tournaments you enter. Your public profile shows your age,
                  never your date of birth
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
              <tr>
                <td>MyKad, MyKid or passport number</td>
                <td>Not required</td>
                <td>
                  Making sure each person has one player record. Only a
                  scrambled form of the number and its last 4 digits are kept.
                  Never shared with organisers
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          You can withdraw this separate consent at any time in Settings.
          Withdrawing it deletes your OKU card, removes your OKU verification
          and hides your name on any OKU prize you have won. Your date of birth
          is used as described above from when you sign up, and your gender once
          you add it to your profile.
        </p>

        <p className="legal-label">Data You Give Us About Someone Else</p>
        <p>
          A guardian or helper may give us another person&apos;s data, such as
          their date of birth, identity document number, disability status or
          OKU card. By doing so, they confirm that they have the authority to
          provide it: as the parent or legal guardian of a child, as a helper
          the player has authorised, or as someone legally appointed to act for
          an adult who lacks capacity. The separate consent for an OKU card is
          given by the person with that authority. It is recorded and can be
          withdrawn in the same way as your own.
        </p>

        <p className="legal-label">Children&apos;s Data</p>
        <p>
          A child under 18 cannot hold their own account and has no login of
          their own. Their parent or legal guardian adds them as a dependent,
          provides their data, and gives any separate consent for them. The
          parent or legal guardian also exercises the child&apos;s rights under
          the PDPA, including access, correction and deletion. We collect only
          what tournament entry needs, and share a child&apos;s data only as
          described under Sharing of Data, as for any player.
        </p>
      </section>

      <section>
        <Heading>3. How We Use Your Data</Heading>
        <ul>
          <li>To create and manage your MCT account.</li>
          <li>To register you for tournaments and verify eligibility.</li>
          <li>To submit ratings to FIDE and MCF on your behalf.</li>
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
                <td>
                  Kept for 30 days after you ask us to delete your account, then
                  deleted in our next scheduled deletion, which runs every two
                  weeks. To cancel the deletion, sign in within the 30 days
                </td>
              </tr>
              <tr>
                <td>Public player profile</td>
                <td>
                  Deleted with your account, even if you have a FIDE ID or a
                  national rating ID
                </td>
              </tr>
              <tr>
                <td>Ratings published by FIDE and MCF</td>
                <td>
                  Kept, including after your account is deleted. We hold a copy
                  of MCF&apos;s published rating list, and of the FIDE record of
                  each player who adds a FIDE ID: the name, ID, title, status
                  and ratings, with nothing that links them to an account. To
                  have our copy of your record deleted, email{" "}
                  <strong>privacy@mychesstour.com</strong>. We copy MCF&apos;s
                  list again every month, so ask MCF to remove you too, or your
                  record comes back. We can&apos;t delete the records FIDE and
                  MCF publish themselves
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
                  Kept indefinitely. After account deletion they no longer show
                  your name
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
            All data we store, including organisers&apos; bank details and any
            documents you upload, is encrypted at rest in our database and file
            storage.
          </li>
          <li>
            Once saved, an organiser&apos;s full bank account number is never
            shown again: the platform and our emails show only its last 4
            digits. It is also masked in our internal change logs, so no
            historical copies of it are kept there.
          </li>
          <li>
            A MyKad, MyKid or passport number is scrambled with a secret key
            before it is stored. We cannot turn the scrambled form back into the
            number. We show only its last 4 digits, to you and to anyone who
            acts for you.
          </li>
          <li>
            Access is enforced at the database level by row-level security, so
            one user&apos;s records are not readable by another.
          </li>
          <li>
            Sensitive personal data (OKU status, date of birth, gender) and
            organisers&apos; bank details are restricted to the specific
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
            processing of your health data at any time, in Settings or by
            contacting us. Withdrawing may affect your ability to enter OKU
            categories.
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
            prizes, and for certification. They can download the list until the
            second day after the tournament&apos;s last day, and can still view
            it on the platform after that. They must use your data only to run
            that tournament, and then delete their copies. Your OKU card, any
            pending or rejected OKU application, and your contact details are
            not shared.
          </li>
          <li>
            <strong>CHIP (chip-in.asia)</strong> — our licensed payment
            processor, which receives the details needed to collect entry fees
            and to disburse organiser payouts, including the organiser&apos;s
            bank account details.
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
          This Privacy Policy is available in English and Bahasa Malaysia. Both
          versions have equal legal effect.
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
