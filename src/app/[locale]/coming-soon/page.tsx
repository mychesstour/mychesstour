import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { isPreLaunch } from "@/lib/pre-launch";
import WaitlistForm from "./_components/WaitlistForm";
import BuildProgress from "./_components/BuildProgress";
import ProgressSkeleton from "./_components/ProgressSkeleton";
import {
  BrowseIcon,
  FamilyIcon,
  PayIcon,
  ProfileCardIcon,
  SparklesIcon,
  TrophyIcon,
} from "./_components/Icons";

const FEATURES = [
  { icon: BrowseIcon, key: "browse" },
  { icon: PayIcon, key: "pay" },
  { icon: ProfileCardIcon, key: "profile" },
  { icon: FamilyIcon, key: "parents" },
  { icon: TrophyIcon, key: "organizers" },
] as const;

export default async function ComingSoonPage() {
  await connection();
  if (!isPreLaunch()) notFound();
  const t = await getTranslations("ComingSoon");

  return (
    <main className="bg-bg-base flex min-h-dvh flex-col justify-center">
      <div className="mx-auto flex w-full max-w-2xl gap-2 px-6 py-8">
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className={`h-2 flex-1 ${i % 2 === 0 ? "bg-gold-bright" : "bg-bg-raised"}`}
          />
        ))}
      </div>

      <div className="mx-auto w-full max-w-2xl px-6 pb-8">
        <p className="text--eyebrow">{t("eyebrow")}</p>
        <h1 className="my-2">{t("tagline")}</h1>
        <p className="text--body mb-2">{t("intro")}</p>
        <div className="my-6 grid gap-4 sm:grid-cols-3">
          {FEATURES.map(({ icon: Icon, key }) => (
            <div key={key} className="card flex flex-col p-4">
              <span className="icon--landing-page">
                <Icon />
              </span>
              <p className="text--ui-label text-gold-bright mb-2 grow">
                {t(`features.${key}.title`)}
              </p>
              <p className="text--small">{t(`features.${key}.body`)}</p>
            </div>
          ))}
          <div className="card flex flex-col border-dashed p-4">
            <span className="icon--landing-page">
              <SparklesIcon />
            </span>
            <p className="text--ui-label text-gold-bright mb-2 grow">
              {t("features.more.title")}
            </p>
            <p className="text--small">{t("features.more.body")}</p>
          </div>
        </div>
        <WaitlistForm />
      </div>
      <section
        id="progress"
        className="border-border mx-auto w-full max-w-2xl border-t px-6 py-8"
      >
        <Suspense fallback={<ProgressSkeleton />}>
          <BuildProgress />
        </Suspense>
      </section>
    </main>
  );
}
