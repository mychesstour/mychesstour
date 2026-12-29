import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { PrizeCategoryRow } from "@/lib/tournaments/prizes";

export default function OkuPrizeNote({
  prizes,
}: {
  prizes: readonly PrizeCategoryRow[] | null | undefined;
}) {
  const t = useTranslations("OkuPrizes");
  const locale = useLocale();
  const names = (prizes ?? [])
    .filter((category) => category.is_oku)
    .map((category) => category.name);
  if (names.length === 0) return null;

  return (
    <p className="font-lato text-text-secondary text-xs">
      {t.rich("note", {
        count: names.length,
        names: new Intl.ListFormat(locale).format(names),
        settings: (chunks) => (
          <Link href="/settings" className="text-gold-bright underline">
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}
