import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import Image from "next/image";
import { Card } from "@/components/ui/card";
import { CircleFlag } from "react-circle-flags";
import { FemaleIcon, MaleIcon } from "@/app/components/Icons";
import { countryByCode, countryName } from "@/lib/reference/countries";
import type { PublicPlayerProfile } from "@/app/[locale]/profile/types";

interface StatCardProps {
  label: string;
  value: string | number;
}

function StatCard({ label, value }: StatCardProps) {
  return (
    <Card className="gap-1 p-5">
      <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
        {label}
      </span>
      <span className="font-cinzel text-text-primary text-2xl font-bold">
        {value}
      </span>
    </Card>
  );
}

interface Props {
  profile: PublicPlayerProfile;
  isOwner: boolean;
}

export default function PublicProfile({ profile, isOwner }: Props) {
  const t = useTranslations("PublicProfile");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  const tNational = useTranslations("NationalRatingIds");
  const initials =
    `${profile.first_name[0] ?? ""}${profile.last_name[0] ?? ""}`.toUpperCase() ||
    "?";

  const fullName = [profile.first_name, profile.last_name]
    .filter(Boolean)
    .join(" ");

  const fide = profile.fide_rating;
  const fmt = (n: number | null | undefined) => (n != null ? n : "—");

  const country = countryByCode(profile.nationality);
  const countryCode = country?.alpha2.toLowerCase();
  const countryLabel = countryName(country?.alpha2, locale) ?? undefined;

  return (
    <div
      className={isOwner ? "px-4 py-6 lg:px-6" : "mx-auto max-w-2xl px-6 py-8"}
    >
      {/* Header */}
      <div className="mb-8 flex items-center gap-5">
        <div className="bg-gold-ghost border-gold-muted font-cinzel text-gold-bright relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 text-xl font-semibold">
          {profile.avatar_url ? (
            <Image
              src={profile.avatar_url}
              alt={t("avatar", { name: fullName || t("profile") })}
              fill
              unoptimized
              className="object-cover"
            />
          ) : (
            initials
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="font-cinzel text-text-primary text-2xl leading-tight font-bold tracking-wide">
            {fullName}{" "}
            {profile.gender && (
              <span
                className="inline-flex items-center align-middle"
                title={tChess(`gender.${profile.gender}`)}
              >
                {profile.gender === "male" ? <MaleIcon /> : <FemaleIcon />}
                <span className="sr-only">
                  {tChess(`gender.${profile.gender}`)}
                </span>
              </span>
            )}
            {country && countryCode && (
              <span
                className="ml-2 inline-flex items-center align-middle"
                title={countryLabel}
              >
                <CircleFlag
                  countryCode={countryCode}
                  height={18}
                  className="size-6"
                  title={countryLabel}
                />
                <span className="sr-only">{countryLabel}</span>
              </span>
            )}
          </h1>
          {(profile.age != null ||
            profile.fide_id != null ||
            profile.national_rating_ids.length > 0) && (
            <p className="font-lato text-text-muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              {profile.age != null && (
                <span>{t("age", { age: profile.age })}</span>
              )}
              {profile.fide_id != null && (
                <span>
                  {t("fideId")}{" "}
                  <Link
                    href={`https://ratings.fide.com/profile/${profile.fide_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-gold-muted hover:text-gold-bright underline-offset-2 hover:underline"
                  >
                    {profile.fide_id}
                  </Link>
                </span>
              )}
              {profile.national_rating_ids.map(
                ({ country, national_rating_id }) => (
                  <span key={country}>
                    {t("nationalRatingId", {
                      country: countryName(country, locale),
                      id: String(national_rating_id),
                    })}
                  </span>
                ),
              )}
            </p>
          )}
          {profile.title && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="font-cinzel bg-info-bg text-info border-info-border inline-block rounded border px-2 py-0.5 text-xs font-bold tracking-widest uppercase">
                {profile.title}
              </span>
            </div>
          )}
        </div>
        {isOwner && (
          <Link
            href="/settings"
            className="btn-secondary shrink-0 px-4 py-2 text-xs"
          >
            {t("edit")}
          </Link>
        )}
      </div>

      {/* Stats */}
      <div
        className={`mb-4 grid grid-cols-2 gap-4 sm:grid-cols-3 ${isOwner ? "xl:grid-cols-5" : ""}`}
      >
        <StatCard
          label={t("tournamentsJoined")}
          value={profile.tournaments_joined}
        />
        <StatCard label={t("fideStandard")} value={fmt(fide?.standard)} />
        <StatCard label={t("fideRapid")} value={fmt(fide?.rapid)} />
        <StatCard label={t("fideBlitz")} value={fmt(fide?.blitz)} />
        {profile.national_rating_ids.length === 0 && (
          <StatCard label={t("nationalRating")} value={fmt(null)} />
        )}
        {profile.national_rating_ids.map(({ country, rating }) => (
          <StatCard
            key={country}
            label={tNational("ratingOf", {
              country: countryName(country, locale),
            })}
            value={fmt(rating)}
          />
        ))}
      </div>
    </div>
  );
}
