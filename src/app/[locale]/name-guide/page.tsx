import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { NAME_GROUPS } from "@/lib/reference/name-examples";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("NameGuide");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function NameGuidePage() {
  const t = await getTranslations("NameGuide");
  const strong = (chunks: React.ReactNode) => (
    <strong className="text-text-primary">{chunks}</strong>
  );
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <div className="card card--featured p-6 sm:p-8">
          <div className="mb-8 text-center">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{t("heading")}</h1>
            <hr className="divider-gold" />
          </div>

          <div className="font-lato text-text-body space-y-6 text-sm leading-relaxed">
            <p className="text-text-secondary">{t("intro")}</p>
            <ul className="text-text-secondary list-disc space-y-1 pl-5">
              <li>{t.rich("firstNameRule", { strong })}</li>
              <li>{t.rich("lastNameRule", { strong })}</li>
              <li>{t("leaveOut")}</li>
            </ul>

            {NAME_GROUPS.map((group) => (
              <section key={group.id}>
                <h2 className="font-cinzel text-gold-muted mb-3 text-sm font-semibold tracking-widest uppercase">
                  {t(`groups.${group.id}.heading`)}
                </h2>
                <p className="text-text-secondary mb-3">
                  {t(`groups.${group.id}.note`)}
                </p>
                <div className="overflow-x-auto">
                  <table className="modal-table">
                    <thead>
                      <tr>
                        <th scope="col">{t("onId")}</th>
                        <th scope="col">{t("firstName")}</th>
                        <th scope="col">{t("lastName")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.examples.map((example) => (
                        <tr key={example.onId}>
                          <td>
                            {example.onId}
                            {example.passport && ` ${t("passport")}`}
                          </td>
                          <td className="text-text-primary">
                            {example.firstName}
                          </td>
                          <td className="text-text-primary">
                            {example.lastName}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}

            <section>
              <h2 className="font-cinzel text-gold-muted mb-3 text-sm font-semibold tracking-widest uppercase">
                {t("singleTitle")}
              </h2>
              <p className="text-text-secondary">{t("single")}</p>
            </section>

            <p className="text-text-muted text-xs">{t("outro")}</p>
          </div>
        </div>
      </main>
    </div>
  );
}
