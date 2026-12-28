import { useLocale, useTranslations } from "next-intl";
import type { PublicPrizeWinner } from "@/services/prizes/public-winners";
import { prizeLabel } from "@/lib/tournaments/prizes";
import { formatRm } from "../../utils";

export default function WinnersTab({
  winners,
}: {
  winners: PublicPrizeWinner[];
}) {
  const locale = useLocale();
  const t = useTranslations("TournamentDetail");
  return (
    <ul className="flex max-w-2xl flex-col gap-3">
      {winners.map((prize) => (
        <li key={prize.prize_id} className="card px-5 py-4">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
              {prizeLabel(prize.category, prize.placement, locale)}
            </p>
            {prize.cash_cents !== null && (
              <span className="font-cinzel text-text-primary text-sm font-semibold">
                {formatRm(prize.cash_cents, locale)}
              </span>
            )}
          </div>
          <p className="font-lato text-text-body text-sm">
            {prize.winner?.name ?? t("deletedPlayer")}
          </p>
        </li>
      ))}
    </ul>
  );
}
