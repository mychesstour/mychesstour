import type { Metadata } from "next";
import { headers } from "next/headers";
import { Cinzel, Lato } from "next/font/google";
import "@/styles/globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AuthProvider } from "@/components/AuthProvider";
import { BugReport } from "@/components/BugReport";
import Footer from "@/components/Footer";
import { HideOnAdmin } from "@/components/HideOnAdmin";
import { WhatsNew } from "@/components/WhatsNew";
import { getNavUser } from "@/services/supabase/permission";
import { toAuthUser } from "@/lib/auth/auth-user";
import { TAGLINE } from "@/lib/brand";
import { isPreLaunch } from "@/lib/pre-launch";
import { isIndexableDeploy, NOINDEX } from "@/lib/seo/indexing";

const themeScript = `(function(){try{var t=localStorage.getItem("theme");if(t==="light")document.documentElement.setAttribute("data-theme","light")}catch(e){}})();`;

const cinzel = Cinzel({
  subsets: ["latin"],
  weight: ["400", "600", "700"],
  variable: "--font-cinzel",
});

const lato = Lato({
  subsets: ["latin"],
  weight: ["300", "400"],
  variable: "--font-lato",
});

const SITE_NAME = "MY Chess Tour";
const SITE_DESCRIPTION =
  "Find and register for chess tournaments across Malaysia. Pay online with FPX, DuitNow QR, or e-wallet.";
const COMING_SOON_TITLE = "MY Chess Tour — Coming Soon";
const COMING_SOON_DESCRIPTION = `${TAGLINE} Join the waitlist.`;

export async function generateMetadata(): Promise<Metadata> {
  const headersList = await headers();
  const host = headersList.get("host") || "";

  const indexable = isIndexableDeploy(host);
  const preLaunch = isPreLaunch();
  const title = preLaunch ? COMING_SOON_TITLE : SITE_NAME;
  const description = preLaunch ? COMING_SOON_DESCRIPTION : SITE_DESCRIPTION;

  return {
    title: {
      default: title,
      template: "%s | MY Chess Tour",
    },
    applicationName: SITE_NAME,
    description,
    robots: indexable ? { index: true, follow: true } : NOINDEX,
    icons: {
      icon: "/mct-logo-square-light.svg",
    },
    openGraph: {
      title,
      description,
      type: "website",
      siteName: SITE_NAME,
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Resolve the signed-in user once per full page load (local getClaims for
  // identity + one PK read for the avatar, both cached per request) so the
  // client store seeds without a round-trip.
  const preLaunch = isPreLaunch();
  const nav = preLaunch ? null : await getNavUser();
  const initialUser = nav
    ? toAuthUser({
        sub: nav.claims.id,
        email: nav.claims.email,
        user_metadata: nav.claims.userMetadata,
      })
    : null;
  const initialAvatar = nav?.avatarUrl ?? null;
  const initialOrganizations = nav?.organizations ?? [];

  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      className={`${cinzel.variable} ${lato.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      {/* A column at least the viewport tall, with the page taking the slack,
          so the footer sits at the bottom of a short page instead of mid-screen. */}
      <body className="flex flex-col">
        <ThemeProvider>
          {preLaunch ? (
            <div className="flex flex-1 flex-col">{children}</div>
          ) : (
            <AuthProvider
              initialUser={initialUser}
              initialAvatar={initialAvatar}
              initialOrganizations={initialOrganizations}
            >
              <div className="flex flex-1 flex-col">{children}</div>
              <HideOnAdmin>
                <Footer />
              </HideOnAdmin>
              <BugReport />
              <WhatsNew />
            </AuthProvider>
          )}
        </ThemeProvider>
      </body>
    </html>
  );
}
