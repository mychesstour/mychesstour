import { Link } from "@/i18n/navigation";
import type { PaymentState } from "../_lib/resolvePaymentState";
import type { ReturnPlayer } from "../_lib/paymentReturn";
import RegistrationPending from "./RegistrationPending";
import { joinNames } from "@/lib/text/join-names";

interface Props {
  state: PaymentState;
  tournamentSlug: string;
  players: ReturnPlayer[];
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function playerLabels(players: ReturnPlayer[]): string {
  return joinNames(players.map((p) => (p.isSelf ? "you" : p.firstName)));
}

function retryQuery(players: ReturnPlayer[]): string {
  const ids =
    players.length > 1
      ? players.map((p) => p.id)
      : players.filter((p) => !p.isSelf).map((p) => p.id);
  return ids.length > 0
    ? `?${ids.map((id) => `participant=${encodeURIComponent(id)}`).join("&")}`
    : "";
}

function confirmedText(players: ReturnPlayer[]): string {
  if (players.length > 1) {
    const audience = players.some((p) => p.isSelf) ? "you" : "them";
    return `Your payment has been confirmed. ${capitalise(playerLabels(players))} are now registered. We look forward to seeing ${audience} at the tournament.`;
  }
  const [player] = players;
  return player && !player.isSelf
    ? `Your payment has been confirmed. ${player.firstName}'s registration is now active. We look forward to seeing them at the tournament.`
    : "Your payment has been confirmed. Your registration is now active. We look forward to seeing you at the tournament.";
}

function failedText(players: ReturnPlayer[]): string {
  if (players.length > 1) {
    return `Your payment was not completed, so the registrations for ${playerLabels(players)} are not yet confirmed. Please try again.`;
  }
  const [player] = players;
  return player && !player.isSelf
    ? `Your payment was not completed, so ${player.firstName}'s registration is not yet confirmed. Please try again.`
    : "Your payment was not completed, so your registration is not yet confirmed. Please try again.";
}

function notFoundText(players: ReturnPlayer[]): string {
  if (players.length === 1 && !players[0].isSelf) {
    return `We couldn't find a registration for ${players[0].firstName} in this tournament.`;
  }
  return players.length > 1
    ? "We couldn't find this payment under your account."
    : "We couldn't find a registration for this tournament under your account.";
}

export default function PaymentStatusView({
  state,
  tournamentSlug,
  players,
}: Props) {
  if (state === "confirmed") {
    return (
      <div className="mx-auto max-w-lg">
        <div className="card card--featured flex flex-col p-8 text-center">
          <div className="confirm-icon" aria-hidden="true">
            ✓
          </div>
          <h1 className="confirm-title">Payment Successful</h1>
          <p className="confirm-body">{confirmedText(players)}</p>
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

  const withRegistration = players.filter((p) => p.registration);
  if (state === "pending" && withRegistration.length > 0) {
    return (
      <RegistrationPending
        registrations={withRegistration.map((p) => ({
          id: p.registration!.id,
          fee_tier: p.registration!.fee_tier,
          name: players.length > 1 ? (p.isSelf ? "You" : p.firstName) : null,
        }))}
        tournamentSlug={tournamentSlug}
      />
    );
  }

  if (state === "failed") {
    return (
      <div className="mx-auto max-w-lg">
        <div className="card card--featured flex flex-col p-8 text-center">
          <div className="confirm-icon confirm-icon--danger" aria-hidden="true">
            ✗
          </div>
          <h1 className="confirm-title">Payment Not Completed</h1>
          <p className="confirm-body">{failedText(players)}</p>
          <Link
            href={`/tournaments/${tournamentSlug}/register${retryQuery(players)}`}
            className="btn-primary mt-2 rounded-md text-center"
          >
            Try Again
          </Link>
          <Link
            href={`/tournaments/${tournamentSlug}`}
            className="btn-secondary mt-4 rounded-md text-center"
          >
            Back to Tournament
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">No registration found</h1>
        <p className="confirm-body">{notFoundText(players)}</p>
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
