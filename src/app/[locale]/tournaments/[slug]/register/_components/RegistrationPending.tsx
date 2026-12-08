import { Link } from "@/i18n/navigation";
import type { RegistrationRow } from "../types";
import { toTitleCase } from "@/app/[locale]/tournaments/utils";

export type PendingRegistration = Pick<RegistrationRow, "id" | "fee_tier"> & {
  name?: string | null;
};

interface Props {
  registrations: PendingRegistration[];
  tournamentSlug: string;
}

export default function RegistrationPending({
  registrations,
  tournamentSlug,
}: Props) {
  const several = registrations.length > 1;
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <div className="confirm-icon" aria-hidden="true">
          ♟
        </div>
        <h1 className="confirm-title">Registration Submitted</h1>
        <p className="confirm-body">
          {several
            ? "Their spots are reserved. These registrations are pending payment confirmation."
            : "Your spot is reserved. Your registration is pending payment confirmation."}
        </p>
        {registrations.map((registration) => (
          <div key={registration.id} className="session-info mt-2 text-left">
            {registration.name && (
              <div className="session-row">
                <span className="session-key">Player</span>
                <span className="session-val">{registration.name}</span>
              </div>
            )}
            <div className="session-row">
              <span className="session-key">Reference</span>
              <span className="session-val font-mono text-xs">
                {registration.id}
              </span>
            </div>
            <div className="session-row">
              <span className="session-key">Fee Tier</span>
              <span className="session-val">
                {toTitleCase(registration.fee_tier)}
              </span>
            </div>
            <div className="session-row">
              <span className="session-key">Status</span>
              <span className="session-val text-amber-400">
                Pending Payment
              </span>
            </div>
          </div>
        ))}
        <Link
          href={`/tournaments/${tournamentSlug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          Back to Tournament
        </Link>
      </div>
    </div>
  );
}
