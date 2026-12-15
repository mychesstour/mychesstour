import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import createIntlMiddleware from "next-intl/middleware";
import { routing } from "@/i18n/routing";
import {
  DEFAULT_LOCALE,
  isLocale,
  LOCALE_COOKIE,
  type Locale,
} from "@/i18n/locales";
import { isUnlocalizedPath, localizePath, splitLocale } from "@/i18n/paths";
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

function trailingSlashRedirect(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (pathname === "/" || !pathname.endsWith("/")) return null;
  const url = new URL(request.url);
  url.pathname = pathname.replace(/\/+$/, "") || "/";
  return NextResponse.redirect(url, 308);
}

export async function proxy(request: NextRequest) {
  const slashless = trailingSlashRedirect(request);
  if (slashless) return withRobotsTag(request, slashless);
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

const intlMiddleware = createIntlMiddleware(routing);

const UNROUTED_PATHS = ["/robots.txt", "/sitemap.xml"];

function isLocalizedPage(pathname: string): boolean {
  return !isUnlocalizedPath(pathname) && !UNROUTED_PATHS.includes(pathname);
}

function preferredLocale(request: NextRequest): Locale {
  const cookie = request.cookies.get(LOCALE_COOKIE)?.value;
  return isLocale(cookie) ? cookie : DEFAULT_LOCALE;
}

function preLaunchResponse(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (isOpenDuringPreLaunch(pathname)) return null;
  if (pathname === "/") {
    return NextResponse.rewrite(
      new URL(localizePath(COMING_SOON_PATH, DEFAULT_LOCALE), request.url),
    );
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
  const localized = isLocalizedPage(pathname);
  const { locale: pathLocale, path } = splitLocale(pathname);

  if (localized && !pathLocale) {
    return withCookies(intlMiddleware(request), supabaseResponse);
  }

  const locale = pathLocale ?? preferredLocale(request);
  const redirectTo = (target: string) =>
    withCookies(
      NextResponse.redirect(
        new URL(localizePath(target, locale), request.url),
      ),
      supabaseResponse,
    );
  const signupStep = request.cookies.get(SIGNUP_STEP_COOKIE)?.value;

  if (path.startsWith("/auth/signup/verify")) {
    if (signupStep !== "verify") return redirectTo("/auth/signup");
  }

  if (path.startsWith("/auth/update-password")) {
    if (!user) return redirectTo("/auth/forgot-password");
    const amr = (user.amr ?? []) as Array<{ method: string } | string>;
    const isRecovery = amr.some(
      (e) => (typeof e === "string" ? e : e.method) === "otp",
    );
    if (!isRecovery) return redirectTo("/");
  }

  const guestOnlyPaths = [
    "/auth/forgot-password",
    "/auth/login",
    "/auth/logout",
    "/auth/signup",
  ];
  if (user && guestOnlyPaths.some((p) => path.startsWith(p))) {
    return redirectTo("/");
  }

  const protectedPaths = ["/admin", "/my", "/organizations/", "/settings"];
  const isProtected = protectedPaths.some((p) => path.startsWith(p));

  if (isProtected && !user) {
    const url = new URL(localizePath("/auth/login", locale), request.url);
    url.searchParams.set("redirectTo", path);
    return withCookies(NextResponse.redirect(url), supabaseResponse);
  }

  return localized
    ? withCookies(intlMiddleware(request), supabaseResponse)
    : supabaseResponse;
}

function withCookies(
  response: NextResponse,
  supabaseResponse: NextResponse,
): NextResponse {
  supabaseResponse.cookies
    .getAll()
    .forEach((cookie) => response.cookies.set(cookie));
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|relay/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
