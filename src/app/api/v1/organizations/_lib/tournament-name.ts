import { NextResponse } from "next/server";
import { errorText } from "@/i18n/api-locale";

export function isTournamentNameTaken(error: {
  code?: string;
  message?: string;
}): boolean {
  return (
    error.code === "23505" &&
    error.message?.includes("uq_tournaments_name_published") === true
  );
}

export function tournamentNameTakenResponse(): NextResponse {
  return NextResponse.json(
    {
      error: { code: "NAME_TAKEN", message: errorText("tournamentNameTaken") },
    },
    { status: 409 },
  );
}
