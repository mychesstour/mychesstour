import { NextRequest, NextResponse } from "next/server";
import {
  INTERNAL_ERROR_MESSAGE,
  logInternalError,
} from "@/lib/http/internal-error";
import { sendRequestReminders } from "@/services/tournaments/request-alerts";
import { closeStartedRequests } from "@/services/tournaments/unreviewed-requests";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";
export const maxDuration = 60;

async function runPass<T>(
  name: string,
  pass: () => Promise<T>,
): Promise<T | null> {
  try {
    return await pass();
  } catch (err) {
    logInternalError(`Tournament requests: the ${name} pass failed`, err);
    return null;
  }
}

async function handlePost(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      {
        error: {
          code: "MISCONFIGURED",
          message: "CRON_SECRET is not configured",
        },
      },
      { status: 500 },
    );
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Invalid or missing cron secret",
        },
      },
      { status: 401 },
    );
  }

  const stats = {
    closed: await runPass("closing", closeStartedRequests),
    reminders: await runPass("reminder", sendRequestReminders),
  };
  console.info(`Tournament requests: ${JSON.stringify(stats)}`);

  if (!stats.closed || !stats.reminders) {
    return NextResponse.json(
      {
        error: { code: "INTERNAL_ERROR", message: INTERNAL_ERROR_MESSAGE },
        data: stats,
      },
      { status: 500 },
    );
  }
  return NextResponse.json({ data: stats }, { status: 200 });
}

export const POST = withAuditContext("cron.tournament-requests", handlePost);
