import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { QuietWhatsNew } from "@/components/whats-new-quiet";
import { Link } from "@/i18n/navigation";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("NotFound");
  return { title: t("title") };
}

export default async function NotFound() {
  const t = await getTranslations("NotFound");

  return (
    <main
      data-no-footer
      className="bg-bg-base flex flex-1 flex-col items-center justify-center gap-8 px-6 text-center"
    >
      <QuietWhatsNew />
      <span className="text-gold-bright text-6xl select-none" aria-hidden>
        ♞
      </span>

      <div className="flex flex-col items-center">
        <h1 className="text-gold-bright text-6xl">404</h1>

        <div className="divider-gold" />

        <h2>{t("title")}</h2>

        <p className="text-text-body max-w-sm pt-4">{t("body")}</p>
      </div>

      <Link href="/" className="btn-primary w-fit px-8 py-3">
        {t("home")}
      </Link>
    </main>
  );
}
