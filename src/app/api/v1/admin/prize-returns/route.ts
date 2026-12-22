import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { loadPrizeReturns } from "@/services/prizes/returns";
import { authorizePlatformAdmin } from "@/app/api/v1/admin/prize-awards/authorize";

export async function GET(): Promise<NextResponse> {
  const auth = await authorizePlatformAdmin(
    "Admin prize returns",
    "platform.manage",
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await loadPrizeReturns();
  if (error)
    return internalErrorResponse("Admin prize returns: failed to load", error);
  return NextResponse.json({ data: { returns: data } }, { status: 200 });
}
