import Link from "next/link";
import type { UnverifiedBankAccount } from "@/services/payouts/unverified";
import { waitingFor } from "@/lib/bank-accounts/waiting-for";
import RetryRegistrationButton from "./RetryRegistrationButton";

function describeState(account: UnverifiedBankAccount): string {
  if (account.status === "rejected") {
    return `Rejected by CHIP${account.rejection_reason ? `: ${account.rejection_reason}` : ""}. The organization needs to enter another account.`;
  }
  if (account.status === "name_mismatch") {
    return "The bank's holder name doesn't match. Review it below.";
  }
  return account.registered_with_gateway
    ? "Registered with CHIP, waiting for its verdict."
    : "Not registered with CHIP yet.";
}

export default function UnverifiedBankAccounts({
  accounts,
  now,
}: {
  accounts: UnverifiedBankAccount[] | null;
  now: Date;
}) {
  return (
    <section className="mb-10">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        Not verified{accounts ? ` (${accounts.length})` : ""}
      </h2>
      <p className="font-lato text-text-muted mb-3 text-sm">
        Approved organizations whose payout account isn&apos;t verified, oldest
        first. Nothing can be paid to them until it is.
      </p>
      {!accounts ? (
        <p className="font-lato text-danger text-sm">
          Couldn&apos;t load the accounts. Refresh to try again.
        </p>
      ) : accounts.length === 0 ? (
        <p className="font-lato text-text-muted text-sm">
          Every approved organization&apos;s account is verified.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {accounts.map((a) => (
            <li key={a.id} className="card flex flex-col gap-2 px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link
                    href={`/admin/applications/${a.organization_id}`}
                    className="font-lato text-text-primary text-sm font-semibold hover:underline"
                  >
                    {a.organization_name}
                  </Link>
                  <p className="font-lato text-text-muted mt-0.5 text-xs">
                    {a.bank_name} •••• {a.account_number_last4} · waiting{" "}
                    {waitingFor(a.created_at, now)}
                  </p>
                </div>
              </div>
              <p className="font-lato text-text-secondary text-xs">
                {describeState(a)}
              </p>
              {a.status === "pending" && (
                <RetryRegistrationButton
                  bankAccountId={a.id}
                  registered={a.registered_with_gateway}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
