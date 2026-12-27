import { NextRequest, NextResponse } from "next/server";
import {
  INTERNAL_ERROR_MESSAGE,
  logInternalError,
} from "@/lib/http/internal-error";
import { closeStartedRequests } from "@/services/tournaments/unreviewed-requests";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";
export const maxDuration = 60;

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

  try {
    const closed = await closeStartedRequests();
    if (closed.cancellations + closed.reschedules > 0) {
      console.info(`Tournament requests: ${JSON.stringify({ closed })}`);
    }
    return NextResponse.json({ data: { closed } }, { status: 200 });
  } catch (err) {
    logInternalError("Tournament requests: the run failed", err);
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: INTERNAL_ERROR_MESSAGE } },
      { status: 500 },
    );
  }
}

export const POST = withAuditContext("cron.tournament-requests", handlePost);
