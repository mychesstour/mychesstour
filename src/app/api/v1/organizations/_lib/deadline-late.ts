import { NextResponse } from "next/server";
import { errorText } from "@/i18n/api-locale";

export function isDeadlineLate(error: { message?: string }): boolean {
  return error.message?.startsWith("REGISTRATION_DEADLINE_LATE") === true;
}

export function deadlineLateResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: errorText("deadlineBeforeSchedule"),
      },
    },
    { status: 422 },
  );
}
