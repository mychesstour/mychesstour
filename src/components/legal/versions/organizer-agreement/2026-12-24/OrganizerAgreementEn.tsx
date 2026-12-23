import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import type { LegalContentProps } from "@/components/legal/shared";

export default function OrganizerAgreementEn({ variant }: LegalContentProps) {
  const Heading = variant === "page" ? "h2" : "h3";
  return (
    <>
      <p>
        This Agreement is between MY Chess Tour (&quot;MCT&quot;,
        &quot;we&quot;, &quot;us&quot;) and the organization accepting it
        (&quot;you&quot;, &quot;the organizer&quot;). It governs how entry fees
        are collected on your behalf, what we deduct, when and how you are paid,
        and what you owe back if a tournament does not go ahead. It applies in
        addition to our Terms of Service and Privacy Policy. Accepting it is a
        condition of listing a tournament and of receiving any payout.
      </p>

      <section>
        <Heading>1. Nature of Entry Fees</Heading>
        <p>
          Entry fees collected through the platform are an{" "}
          <strong>administration fee</strong> paid by each player in exchange
          for you organizing the event — venue, arbiters, equipment, staffing,
          and national or FIDE rating fees. They are consideration for a service
          rendered.
        </p>
        <p>
          Entry fees are not a stake, a wager, or a contribution to a pool that
          any competitor may win. They do not fund prizes, and no portion of any
          player&apos;s entry fee is redistributed to another player as
          winnings.
        </p>
      </section>

      <section>
        <Heading>2. Prize Funding</Heading>
        <p>
          Every prize you declare must be funded from a source outside the entry
          fees. When you create a tournament you must name that source for each
          prize:
        </p>
        <ul>
          <li>a sponsor;</li>
          <li>a grant or government funding; or</li>
          <li>your organization&apos;s own funds.</li>
        </ul>
        <p>
          You warrant that the source you declare is accurate and that the money
          is or will be available. A tournament whose declared prizes have no
          external source cannot be published. Misdeclaring a funding source is
          a material breach of this Agreement.
        </p>
      </section>

      <section>
        <Heading>3. Commission and Fees</Heading>
        <p>
          MCT charges a platform commission on each paid entry: a percentage of
          the entry fee you set, rounded down to the nearest sen, or a minimum
          amount if that is higher. Both depend on your organization&apos;s
          pricing plan. A free entry pays no commission. The commission is
          always deducted from your revenue: players pay exactly your entry fee,
          and nothing is added at checkout.
        </p>
        <p>
          The rate and minimum that apply are shown when you create a tournament
          and, once it is published, on its management page.
        </p>
        <p>
          Payment processing charges levied by our payment processor are borne
          by MCT out of the commission, except where a transfer fails because of
          details you supplied (see clause 11).
        </p>
        <p>MCT may change the commission rate and minimum:</p>
        <ul>
          <li>
            an <strong>increase</strong> in either takes effect no earlier than{" "}
            <strong>30 days</strong> after MCT notifies you of it by email;
          </li>
          <li>
            a <strong>reduction</strong> may take effect immediately; and
          </li>
          <li>
            a tournament&apos;s rate and minimum are{" "}
            <strong>fixed when it is published</strong>, including when it is
            published to await prize funding. Later changes never apply to it,
            whether or not anyone has registered.
          </li>
        </ul>
      </section>

      <section>
        <Heading>4. Payout Schedule</Heading>
        <p>
          Your payout is your net revenue in full — entry fees collected, less
          the commission, less any refunds issued. Prize money is never deducted
          from it.
        </p>
        <ul>
          <li>
            Payouts are disbursed automatically{" "}
            <strong>
              three days after the tournament&apos;s final scheduled session
            </strong>
            , calculated in the venue&apos;s own timezone.
          </li>
          <li>
            Payouts are made in Malaysian Ringgit (MYR) only, to a verified bank
            account held in Malaysia.
          </li>
          <li>
            A payout is only released once the balance reaches a minimum of{" "}
            <strong>RM 10.00</strong>. Amounts below that are carried forward.
          </li>
          <li>
            A zero balance is a normal outcome, not an error — it means nothing
            is currently payable.
          </li>
        </ul>
      </section>

      <section>
        <Heading>5. Early Payouts</Heading>
        <p>
          You may request payment of part of your revenue before the tournament
          ends, including while registration is still open. Early payouts are
          granted <strong>at the platform&apos;s sole discretion</strong> and
          are subject to all of the following:
        </p>
        <ul>
          <li>
            the total advanced must not exceed <strong>50%</strong> of net
            revenue at the time of the request;
          </li>
          <li>
            at most <strong>two</strong> early payouts per tournament;
          </li>
          <li>
            no early payout is available where a third-party beneficiary has
            been nominated (clause 6); and
          </li>
          <li>
            no early payout is available while a cancellation request or an
            unresolved refund is outstanding.
          </li>
        </ul>
        <p>
          A refused request is not a breach by us and creates no entitlement to
          reasons.
        </p>
      </section>

      <section>
        <Heading>6. Nominating a Beneficiary</Heading>
        <p>
          You may nominate another organization approved on the platform to
          receive the payout for a tournament in your place. The nominated
          organization must be in good standing and hold a verified bank
          account. Nominating a beneficiary changes only who receives the money:{" "}
          <strong>
            you remain fully liable under this Agreement regardless of who is
            paid
          </strong>
          , including for refunds, claw-back and any shortfall. Payment to the
          beneficiary discharges our obligation to you in full, and any dispute
          between you and the beneficiary is a matter between you.
        </p>
      </section>

      <section>
        <Heading>7. Refunds and Cancellation</Heading>
        <p>
          Cancelling a published tournament requires our approval. Where a
          cancellation is approved:
        </p>
        <ul>
          <li>
            every confirmed player is refunded <strong>in full</strong> — the
            player is made whole for everything they paid;
          </li>
          <li>
            your revenue for that tournament goes to zero, and no payout is
            made; and
          </li>
          <li>MCT does not retain its commission on a cancelled tournament.</li>
        </ul>
        <p>
          Refunds to individual players outside a cancellation are governed by
          the refund policy shown on your tournament page at the time of
          registration.
        </p>
      </section>

      <section>
        <Heading>8. Claw-back of Advances</Heading>
        <p>
          An early payout is an{" "}
          <strong>advance against revenue that has not yet been earned</strong>,
          not a final settlement. If the tournament is subsequently cancelled,
          or refunds reduce your net revenue below the amount already advanced,
          the difference becomes immediately repayable by you on demand. We may
          recover it by deducting from payouts due to you on any other
          tournament, by invoicing you directly, or by both. Where a significant
          amount remains unpaid after we have demanded it, we may also take
          legal action against you to recover it. This obligation survives
          termination of this Agreement and applies regardless of whether a
          beneficiary received the funds.
        </p>
      </section>

      <section>
        <Heading>9. Platform-Managed Prize Distribution</Heading>
        <p>
          By default you pay your winners directly and MCT is not involved. You
          may instead appoint MCT to collect and distribute the prize pool for a
          tournament. Where you do:
        </p>
        <ul>
          <li>
            the full declared prize pool must be paid to MCT and cleared{" "}
            <strong>before any winner is paid</strong>; a partially funded pool
            is not distributed;
          </li>
          <li>
            prize money is held separately from your entry-fee revenue and is
            never applied against your payouts, commission or claw-back;
          </li>
          <li>
            when you publish the tournament, MCT sends each funder you name a
            request to pay their share. The tournament is not listed publicly,
            and registration does not open, until the pool is fully funded. You
            must give MCT a valid contact for every funder;
          </li>
          <li>
            distribution follows the final results as certified by the
            tournament arbiter: you enter each winner, MCT reviews each award
            before any money moves, and a prize is paid only to a confirmed
            participant, by transfer to the bank account they have registered
            with MCT once it has been verified;
          </li>
          <li>
            MCT never pays out more prize money than it has collected for the
            tournament;
          </li>
          <li>
            any part of the pool that is not awarded — a prize with no eligible
            winner, a forfeited prize, or anything paid in beyond the declared
            prizes — is returned to the parties that funded it, in proportion to
            what each paid in and less any transfer costs, once every award for
            the tournament has been settled;
          </li>
          <li>
            a prize that remains unclaimed twelve months after the tournament
            ends is treated the same way; and
          </li>
          <li>
            if the tournament is cancelled before results are certified, the
            entire pool is returned to the funders.
          </li>
        </ul>
      </section>

      <section>
        <Heading>10. Changes to a Tournament</Heading>
        <p>
          Players commit money on the strength of what your listing says, so a
          listing freezes in two stages:
        </p>
        <ul>
          <li>
            as soon as one player has paid, the{" "}
            <strong>money fields lock</strong> — entry fees and declared prizes
            can no longer be changed (the commission rate is already fixed at
            publication, see clause 3); and
          </li>
          <li>
            when the tournament starts, <strong>everything else locks</strong>.
          </li>
        </ul>
        <p>
          A change that would materially disadvantage players who have already
          paid — a different venue, a different date, a reduced prize fund —
          must be handled as a cancellation and refund, not as an edit.
        </p>
      </section>

      <section>
        <Heading>11. Bank Details and Verification</Heading>
        <p>
          You are responsible for the accuracy of the bank details you provide,
          and for keeping them current.
        </p>
        <ul>
          <li>
            A transfer that fails, is delayed, or reaches the wrong recipient
            because of details you supplied is your cost, not ours, including
            any charge levied by the receiving bank.
          </li>
          <li>
            Business verification documents (SSM or ROS registration and
            supporting evidence) must be current, genuine, and legitimately
            yours. Submitting a false or altered document terminates this
            Agreement immediately.
          </li>
          <li>
            We may re-verify your organization or bank details at any time and
            may hold payouts while verification is outstanding.
          </li>
        </ul>
      </section>

      <section>
        <Heading>12. Payment Processor</Heading>
        <p>
          Collection from players and disbursement to you are performed by CHIP
          (chip-in.asia), our licensed payment processor. Funds are held by the
          processor, not by MCT, until disbursed. The processor&apos;s own
          record of a transaction is authoritative as to whether and when a
          payment or transfer occurred. Your use of the platform is additionally
          subject to the processor&apos;s terms where they apply to you.
        </p>
      </section>

      <section>
        <Heading>13. Withholding and Suspension</Heading>
        <p>
          We may withhold a payout, suspend your ability to publish tournaments,
          or both, where:
        </p>
        <ul>
          <li>we reasonably suspect fraud or misrepresentation;</li>
          <li>a player dispute, chargeback or refund claim is unresolved;</li>
          <li>business verification has failed, lapsed, or is under review;</li>
          <li>a repayable amount under clause 8 is outstanding; or</li>
          <li>we are required to do so by law or by our processor.</li>
        </ul>
        <p>
          We will tell you why, and release the payout once the reason is
          resolved. Withholding is not forfeiture: money that is properly yours
          remains yours.
        </p>
      </section>

      <section>
        <Heading>14. Amendments and Re-acceptance</Heading>
        <p>
          This Agreement is versioned and dated. When we publish a new version
          we will notify you, and your organization must accept it before
          further payouts are released. Continuing to use the platform does not
          by itself constitute acceptance of a new version — an explicit
          acceptance is recorded against your organization, together with the
          version, the time, and the person who accepted it. Tournaments already
          published continue to run under the terms of the version in force when
          they were published.
        </p>
      </section>

      <section>
        <Heading>15. Governing Law and Contact</Heading>
        <p>
          This Agreement is governed by the laws of Malaysia, and the courts of
          Malaysia have exclusive jurisdiction over any dispute arising from it.
          For questions about this Agreement, contact us at{" "}
          <strong>{SUPPORT_EMAIL}</strong>.
        </p>
      </section>

      <section>
        <Heading>16. Language</Heading>
        <p>
          This Agreement is available in English and Bahasa Malaysia. If the two
          versions differ, the English version prevails.
        </p>
      </section>
    </>
  );
}
