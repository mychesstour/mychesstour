import { Link } from "@/i18n/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { NOINDEX } from "@/lib/seo/indexing";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("PrizeFunding");
  return { title: { absolute: t("metaTitle") }, robots: NOINDEX };
}

// Where CHIP returns a sponsor after paying into a platform-distributed prize
// pool (#523). The sponsor usually has no account here, and the payment's
// outcome is recorded by the CHIP webhook, not by this page, so it only says
// what happens next. CHIP emails its own receipt.
export default async function PrizeFundingThankYouPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const failed = status === "failed";
  const t = await getTranslations("PrizeFunding");

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-2xl px-6 py-10 md:px-10">
        <div className="mx-auto max-w-lg">
          <div className="card card--featured flex flex-col p-8 text-center">
            {failed ? (
              <>
                <h1 className="confirm-title">{t("failedTitle")}</h1>
                <p className="confirm-body">{t("failedBody")}</p>
              </>
            ) : (
              <>
                <h1 className="confirm-title">{t("thanksTitle")}</h1>
                <p className="confirm-body">{t("thanksBody")}</p>
              </>
            )}
            <Link href="/" className="btn-primary mt-2 rounded-md text-center">
              {t("browse")}
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
