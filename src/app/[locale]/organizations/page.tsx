import { Link } from "@/i18n/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { TrophyIcon, PayIcon, BrowseIcon } from "@/app/components/Icons";
import { getAuthClaims } from "@/services/supabase/permission";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrganizerHub");
  return {
    title: { absolute: t("metaTitle") },
    description: t("metaDescription"),
  };
}

function ChartIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="size-6"
    >
      <path d="M18.375 2.25c-1.035 0-1.875.84-1.875 1.875v15.75c0 1.035.84 1.875 1.875 1.875h.75c1.035 0 1.875-.84 1.875-1.875V4.125c0-1.036-.84-1.875-1.875-1.875h-.75ZM9.75 8.625c0-1.036.84-1.875 1.875-1.875h.75c1.036 0 1.875.84 1.875 1.875v11.25c0 1.035-.84 1.875-1.875 1.875h-.75a1.875 1.875 0 0 1-1.875-1.875V8.625ZM3 13.125c0-1.036.84-1.875 1.875-1.875h.75c1.036 0 1.875.84 1.875 1.875v6.75c0 1.035-.84 1.875-1.875 1.875h-.75A1.875 1.875 0 0 1 3 19.875v-6.75Z" />
    </svg>
  );
}

function BellIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="size-6"
    >
      <path
        fillRule="evenodd"
        d="M5.25 9a6.75 6.75 0 0 1 13.5 0v.75c0 2.123.8 4.057 2.118 5.52a.75.75 0 0 1-.297 1.206c-1.544.57-3.16.99-4.831 1.243a3.75 3.75 0 1 1-7.48 0 24.585 24.585 0 0 1-4.831-1.244.75.75 0 0 1-.298-1.205A8.217 8.217 0 0 0 5.25 9.75V9Zm4.502 8.9a2.25 2.25 0 1 0 4.496 0 25.057 25.057 0 0 1-4.496 0Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="size-6"
    >
      <path
        fillRule="evenodd"
        d="M12.516 2.17a.75.75 0 0 0-1.032 0 11.209 11.209 0 0 1-7.877 3.08.75.75 0 0 0-.722.515A12.74 12.74 0 0 0 2.25 9.75c0 5.942 4.064 10.933 9.563 12.348a.749.749 0 0 0 .374 0c5.499-1.415 9.563-6.406 9.563-12.348 0-1.39-.223-2.73-.635-3.985a.75.75 0 0 0-.722-.516l-.143.001c-2.996 0-5.717-1.17-7.734-3.08Zm3.094 8.016a.75.75 0 1 0-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.14-.094l3.75-5.25Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

const FEATURES = [
  { icon: <TrophyIcon />, key: "publish" },
  { icon: <BrowseIcon />, key: "registrations" },
  { icon: <PayIcon />, key: "payments" },
  { icon: <ChartIcon />, key: "analytics" },
  { icon: <BellIcon />, key: "communication" },
  { icon: <ShieldIcon />, key: "verified" },
] as const;

export default async function OrganizerLandingPage() {
  const claims = await getAuthClaims();
  const t = await getTranslations("OrganizerHub");
  const applyHref = claims
    ? "/organizations/apply"
    : "/auth/login?redirectTo=/organizations/apply&message=login-required";

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />

      <main>
        {/* Hero */}
        <section className="mx-auto max-w-3xl px-6 py-16 text-center md:px-10">
          <p className="text--eyebrow mb-4">{t("eyebrow")}</p>
          <h1 className="mb-4">{t("heading")}</h1>
          <p className="text--body text-text-secondary mx-auto mb-8 max-w-xl">
            {t("intro")}
          </p>
          <Link
            href={applyHref}
            className="btn-primary inline-block w-auto px-10 py-3"
          >
            {t("apply")}
          </Link>
        </section>

        {/* Decorative divider */}
        <div className="mx-auto flex max-w-3xl gap-2 px-6 md:px-10">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className={`h-1 flex-1 rounded-full ${i % 2 === 0 ? "bg-gold-bright" : "bg-bg-raised"}`}
            />
          ))}
        </div>

        {/* Features */}
        <section className="mx-auto max-w-3xl px-6 py-12 md:px-10">
          <h2 className="mb-2 text-center">{t("everything")}</h2>
          <p className="text--body text-text-muted mb-10 text-center">
            {t("builtFor")}
          </p>
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon, key }) => (
              <div key={key} className="card flex flex-col p-5">
                <span className="icon--landing-page">{icon}</span>
                <p className="text--ui-label mb-2">
                  {t(`features.${key}.title`)}
                </p>
                <p className="text--small">{t(`features.${key}.body`)}</p>
              </div>
            ))}
          </div>
        </section>

        {/* CTA banner */}
        <section className="border-border mx-auto max-w-3xl border-t px-6 py-12 text-center md:px-10">
          <h2 className="mb-3">{t("ready")}</h2>
          <p className="text--body text-text-secondary mb-8">
            {t("readyBody")}
          </p>
          <Link
            href={applyHref}
            className="btn-primary inline-block w-auto px-10 py-3"
          >
            {t("apply")}
          </Link>
        </section>
      </main>
    </div>
  );
}
