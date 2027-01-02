import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { UnavailableReason } from "./RegisterForm";

export default async function NothingToRegister({
  slug,
  onlySelfReason,
}: {
  slug: string;
  onlySelfReason: UnavailableReason | null;
}) {
  const t = await getTranslations("Register");
  const [title, body] =
    onlySelfReason === "confirmed"
      ? [t("alreadyRegistered"), t("confirmedPlace")]
      : onlySelfReason === "withdrawn"
        ? [t("cantRegisterAgain"), t("entryRefunded")]
        : [t("noOneLeft"), t("everyoneRegistered")];
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">{title}</h1>
        <p className="confirm-body">{body}</p>
        <Link
          href={`/tournaments/${slug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          {t("backToTournament")}
        </Link>
      </div>
    </div>
  );
}
