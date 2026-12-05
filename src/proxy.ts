import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SIGNUP_STEP_COOKIE } from "@/lib/auth/signup-cookie";
import { SESSION_ONLY_COOKIE, stripPersistence } from "@/lib/auth/session-cookie";
import { applyCorsHeaders, enforceApiOrigin } from "@/lib/http/origin-policy";
import {
  COMING_SOON_PATH,
  isOpenDuringPreLaunch,
  isPreLaunch,
} from "@/lib/pre-launch";
import { enforceApiBaseline } from "@/services/rate-limit/limiter";
import { isIndexableDeploy, NOINDEX_HEADER } from "@/lib/seo/indexing";

export async function proxy(request: NextRequest) {
  const refused = enforceApiOrigin(request);
  const response =
    refused ?? applyCorsHeaders(request, await handleRequest(request));
  return withRobotsTag(request, response);
}

function withRobotsTag(
  request: NextRequest,
  response: NextResponse,
): NextResponse {
  if (!isIndexableDeploy(request.headers.get("host") ?? "")) {
    response.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  }
  return response;
}

function preLaunchResponse(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (isOpenDuringPreLaunch(pathname)) return null;
  if (pathname === "/") {
    return NextResponse.rewrite(new URL(COMING_SOON_PATH, request.url));
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      { status: 404 },
    );
  }
  return NextResponse.redirect(new URL("/", request.url));
}

async function handleRequest(request: NextRequest): Promise<NextResponse> {
  if (isPreLaunch()) {
    const gated = preLaunchResponse(request);
    if (gated) return gated;
  }

  let supabaseResponse = NextResponse.next({ request });

  const sessionOnly = request.cookies.get(SESSION_ONLY_COOKIE)?.value === "1";

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          const toSet = sessionOnly
            ? stripPersistence(cookiesToSet)
            : cookiesToSet;
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          toSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const { data: claimsData } = await supabase.auth.getClaims();
  const user = claimsData?.claims ?? null;

  const limited = await enforceApiBaseline(request, user?.sub ?? null);
  if (limited) return limited;

  const { pathname } = request.nextUrl;
  const signupStep = request.cookies.get(SIGNUP_STEP_COOKIE)?.value;

  if (pathname.startsWith("/auth/signup/verify")) {
    if (signupStep !== "verify") {
      return NextResponse.redirect(new URL("/auth/signup", request.url));
    }
  }

  if (pathname.startsWith("/auth/update-password")) {
    if (!user) {
      return NextResponse.redirect(
        new URL("/auth/forgot-password", request.url),
      );
    }
    const amr = (user.amr ?? []) as Array<{ method: string } | string>;
    const isRecovery = amr.some(
      (e) => (typeof e === "string" ? e : e.method) === "otp",
    );
    if (!isRecovery) {
      return NextResponse.redirect(new URL("/", request.url));
    }
  }

  const guestOnlyPaths = [
    "/auth/forgot-password",
    "/auth/login",
    "/auth/logout",
    "/auth/signup",
  ];
  if (user && guestOnlyPaths.some((p) => pathname.startsWith(p))) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  const protectedPaths = ["/admin", "/my", "/organizations/", "/settings"];
  const isProtected = protectedPaths.some((path) =>
    request.nextUrl.pathname.startsWith(path),
  );

  if (isProtected && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/login";
    url.searchParams.set("redirectTo", request.nextUrl.pathname);
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
