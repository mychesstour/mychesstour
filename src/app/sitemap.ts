import type { MetadataRoute } from "next";
import { unstable_cache } from "next/cache";
import { buildSitemap, type SitemapTournament } from "@/lib/seo/sitemap";
import {
  ONE_DAY_SECONDS,
  TOURNAMENTS_LIST_TAG,
} from "@/lib/tournaments/cache-tags";
import { createAnonClient } from "@/services/supabase/anon";

export const dynamic = "force-dynamic";

const loadPublishedTournaments = unstable_cache(
  async (): Promise<SitemapTournament[]> => {
    const { data, error } = await createAnonClient()
      .from("tournaments")
      .select("slug, status, timezone, end_date, updated_at")
      .eq("status", "published")
      .order("start_date", { ascending: true });
    if (error) {
      throw new Error(`sitemap: tournaments query failed: ${error.message}`);
    }
    return (data ?? []).flatMap(({ end_date, ...t }) =>
      end_date ? [{ ...t, end_date }] : [],
    );
  },
  ["sitemap-tournaments"],
  { revalidate: ONE_DAY_SECONDS, tags: [TOURNAMENTS_LIST_TAG] },
);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemap(await loadPublishedTournaments(), new Date());
}
