import { NextRequest, NextResponse } from "next/server";
import {
  compareVersions,
  entryInLocale,
  isReleaseVersion,
  releasedEntries,
} from "@/lib/changelog";
import { loadChangelog } from "@/services/github/releases";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

/**
 * GET /api/v1/changelog?after=v0.10.0-alpha
 *
 * The releases newer than `after` that this build carries, newest first
 * (#640). The "What's new" dialog calls it with the last release a browser
 * saw, only when that's older than the build's own version, so it never
 * downloads the whole changelog. Public: the releases are public on GitHub.
 */
async function handleGet(request: NextRequest): Promise<NextResponse> {
  const after = request.nextUrl.searchParams.get("after");
  if (!after || !isReleaseVersion(after)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "after must be a release version, such as v0.10.0-alpha",
        },
      },
      { status: 400 },
    );
  }

  // loadChangelog has logged the failure.
  const changelog = await loadChangelog();
  if (!changelog) {
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: errorText("internal") } },
      { status: 503 },
    );
  }

  const locale = apiLocale();
  const entries = releasedEntries(
    changelog.map((entry) => entryInLocale(entry, locale)),
    process.env.APP_VERSION ?? "",
  ).filter((entry) => compareVersions(entry.version, after) > 0);
  return NextResponse.json({ data: { entries } });
}

export const GET = withRequestLocale(handleGet);
