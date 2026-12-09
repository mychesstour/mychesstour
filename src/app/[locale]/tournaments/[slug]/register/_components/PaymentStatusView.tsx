import { useLocale, useTranslations } from "next-intl";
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

function retryQuery(players: ReturnPlayer[]): string {
  const ids =
    players.length > 1
      ? players.map((p) => p.id)
      : players.filter((p) => !p.isSelf).map((p) => p.id);
  return ids.length > 0
    ? `?${ids.map((id) => `participant=${encodeURIComponent(id)}`).join("&")}`
    : "";
}

export default function PaymentStatusView({
  state,
  tournamentSlug,
  players,
}: Props) {
  const t = useTranslations("Register.result");
  const tRegister = useTranslations("Register");
  const locale = useLocale();
  const firstName = (p: ReturnPlayer) => p.firstName || t("thisPlayer");
  const playerLabels = joinNames(
    players.map((p) => (p.isSelf ? t("you") : firstName(p))),
    locale,
  );
  const [only] = players;
  const other = players.length === 1 && only && !only.isSelf ? only : null;

  if (state === "confirmed") {
    const text =
      players.length > 1
        ? t("confirmedSeveral", {
            players: capitalise(playerLabels),
            audience: players.some((p) => p.isSelf) ? "you" : "them",
          })
        : other
          ? t("confirmedOther", { name: firstName(other) })
          : t("confirmedSelf");
    return (
      <div className="mx-auto max-w-lg">
        <div className="card card--featured flex flex-col p-8 text-center">
          <div className="confirm-icon" aria-hidden="true">
            ✓
          </div>
          <h1 className="confirm-title">{t("successTitle")}</h1>
          <p className="confirm-body">{text}</p>
          <Link
            href={`/tournaments/${tournamentSlug}`}
            className="btn-secondary mt-2 rounded-md text-center"
          >
            {tRegister("backToTournament")}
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
          name:
            players.length > 1
              ? p.isSelf
                ? tRegister("you")
                : firstName(p)
              : null,
        }))}
        tournamentSlug={tournamentSlug}
      />
    );
  }

  if (state === "failed") {
    const text =
      players.length > 1
        ? t("failedSeveral", { players: playerLabels })
        : other
          ? t("failedOther", { name: firstName(other) })
          : t("failedSelf");
    return (
      <div className="mx-auto max-w-lg">
        <div className="card card--featured flex flex-col p-8 text-center">
          <div className="confirm-icon confirm-icon--danger" aria-hidden="true">
            ✗
          </div>
          <h1 className="confirm-title">{t("failedTitle")}</h1>
          <p className="confirm-body">{text}</p>
          <Link
            href={`/tournaments/${tournamentSlug}/register${retryQuery(players)}`}
            className="btn-primary mt-2 rounded-md text-center"
          >
            {t("tryAgain")}
          </Link>
          <Link
            href={`/tournaments/${tournamentSlug}`}
            className="btn-secondary mt-4 rounded-md text-center"
          >
            {tRegister("backToTournament")}
          </Link>
        </div>
      </div>
    );
  }

  const noneText = other
    ? t("noneOther", { name: firstName(other) })
    : players.length > 1
      ? t("noneSeveral")
      : t("noneSelf");
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">{t("noneTitle")}</h1>
        <p className="confirm-body">{noneText}</p>
        <Link
          href={`/tournaments/${tournamentSlug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          {tRegister("backToTournament")}
        </Link>
      </div>
    </div>
  );
}
