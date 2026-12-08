import { Suspense } from "react";
import { unstable_cache } from "next/cache";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import TournamentsClient from "./tournaments/_components/TournamentsClient";
import TournamentsGridSkeleton from "./tournaments/_components/TournamentsGridSkeleton";
import ProfileNudge from "./tournaments/_components/ProfileNudge";
import type { Tournament } from "./tournaments/types";
import { ONE_DAY_SECONDS, TOURNAMENTS_LIST_TAG } from "@/lib/tournaments/cache-tags";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";
import { GET as listTournaments } from "@/app/api/v1/tournaments/route";
import { callRoute } from "@/lib/http/call-route";

// Must be a literal — Next statically analyzes this export. Mirrors ONE_DAY_SECONDS (86400).
export const revalidate = 86400;

export const metadata: Metadata = {
  // The layout's "%s | MY Chess Tour" template only applies to child
  // segments, not this root page, so the brand suffix is written out here.
  title: { absolute: "Upcoming Chess Tournaments in Malaysia | MY Chess Tour" },
  description:
    "See all upcoming open chess tournaments in Malaysia. Filter by state, format, and rating. Register online and pay securely with FPX, DuitNow QR, or e-wallet.",
  openGraph: {
    title: "Upcoming Chess Tournaments in Malaysia | MY Chess Tour",
    description:
      "See all upcoming open chess tournaments in Malaysia. Filter by state, format, and rating. Register online and pay securely with FPX, DuitNow QR, or e-wallet.",
    type: "website",
    siteName: "MY Chess Tour",
  },
  twitter: {
    card: "summary",
    title: "Upcoming Chess Tournaments in Malaysia | MY Chess Tour",
    description:
      "See all upcoming open chess tournaments in Malaysia. Filter by state, format, and rating. Register online and pay securely with FPX, DuitNow QR, or e-wallet.",
  },
};

const loadTournaments = unstable_cache(
  async (): Promise<Tournament[]> => {
    const res = await callRoute(listTournaments, "/api/v1/tournaments");
    if (!res.ok) {
      throw new Error(`GET /api/v1/tournaments returned ${res.status}`);
    }
    const json = await res.json();
    return json.data ?? [];
  },
  ["tournaments-list"],
  { revalidate: ONE_DAY_SECONDS, tags: [TOURNAMENTS_LIST_TAG] },
);

async function TournamentsData() {
  let tournaments: Tournament[] = [];

  try {
    tournaments = await loadTournaments();
  } catch {
    // Network error — render page with empty list rather than crashing
  }

  // The instant the page rendered, from which the client derives each
  // tournament's own "today" in its venue's timezone. Sent as an instant rather
  // than one shared date so SSR and hydration agree on it, and so venues in
  // different zones can bucket differently at the same moment.
  const now = new Date().toISOString();
  return <TournamentsClient tournaments={tournaments} now={now} />;
}

// Signed-in players with a half-empty profile get a dismissible nudge above the
// list. "Incomplete" = missing gender, date of birth, or nationality (the
// broadly-needed fields); FIDE/MCF IDs are situational and handled at registration.
async function ProfileNudgeSlot() {
  const claims = await getAuthClaims();
  if (!claims) return null;

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("player_profiles")
    .select("gender, date_of_birth, nationality")
    .eq("user_id", claims.id)
    .maybeSingle();

  const incomplete =
    !profile ||
    profile.gender == null ||
    profile.date_of_birth == null ||
    profile.nationality == null;
  if (!incomplete) return null;

  return <ProfileNudge />;
}

export default function HomePage() {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <div className="mx-auto w-full max-w-6xl px-4">
        <Suspense fallback={null}>
          <ProfileNudgeSlot />
        </Suspense>
      </div>
      <Suspense fallback={<TournamentsGridSkeleton />}>
        <TournamentsData />
      </Suspense>
    </div>
  );
}
