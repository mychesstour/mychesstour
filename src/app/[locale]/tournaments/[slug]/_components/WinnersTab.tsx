import { useLocale } from "next-intl";
import type { PublicPrizeWinners } from "@/services/prizes/public-winners";
import { formatRm } from "../../utils";

export default function WinnersTab({
  winners,
}: {
  winners: PublicPrizeWinners[];
}) {
  const locale = useLocale();
  return (
    <ul className="flex max-w-2xl flex-col gap-3">
      {winners.map((prize) => (
        <li key={prize.key} className="card px-5 py-4">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
              {prize.place
                ? `${prize.category} — ${prize.place}`
                : prize.category}
            </p>
            {prize.amount_cents > 0 && (
              <span className="font-cinzel text-text-primary text-sm font-semibold">
                {formatRm(prize.amount_cents, locale)}
              </span>
            )}
          </div>
          <ul className="flex flex-col gap-1">
            {prize.winners.map((w) => (
              <li
                key={w.player_id}
                className="font-lato text-text-body text-sm"
              >
                {w.name}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
