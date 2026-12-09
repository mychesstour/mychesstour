import type { MetadataRoute } from "next";
import { LOCALES } from "@/i18n/locales";
import { pageUrl } from "@/i18n/urls";
import {
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { isPubliclyListed } from "@/lib/tournaments/listing";

export const SITEMAP_STATIC_PATHS = [
  "/",
  "/changelogs",
  "/organizations",
  "/terms",
  "/privacy",
  "/organizer-agreement",
] as const;

export interface SitemapTournament {
  slug: string | null;
  status: string;
  timezone: string | null;
  end_date: string;
  updated_at: string;
}

function localizedEntries(
  path: string,
  lastModified?: string,
): MetadataRoute.Sitemap {
  const languages = Object.fromEntries(
    LOCALES.map((locale) => [locale, pageUrl(path, locale)]),
  );
  return LOCALES.map((locale) => ({
    url: pageUrl(path, locale),
    ...(lastModified ? { lastModified } : {}),
    alternates: { languages },
  }));
}

export function isInSitemap(tournament: SitemapTournament, now: Date): boolean {
  if (tournament.status !== "published" || !tournament.slug) return false;
  const today = getTodayInTimeZone(resolveTimeZone(tournament.timezone), now);
  return isPubliclyListed(tournament.end_date, today);
}

export function buildSitemap(
  tournaments: SitemapTournament[],
  now: Date,
): MetadataRoute.Sitemap {
  return [
    ...SITEMAP_STATIC_PATHS.flatMap((path) => localizedEntries(path)),
    ...tournaments.flatMap((tournament) =>
      tournament.slug && isInSitemap(tournament, now)
        ? localizedEntries(
            `/tournaments/${encodeURIComponent(tournament.slug)}`,
            tournament.updated_at,
          )
        : [],
    ),
  ];
}
