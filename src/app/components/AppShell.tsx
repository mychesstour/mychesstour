import { Cinzel, Lato } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import "@/styles/globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AuthProvider } from "@/components/AuthProvider";
import { BugReport } from "@/components/BugReport";
import Footer from "@/components/Footer";
import { WhatsNew } from "@/components/WhatsNew";
import { DeletionCancelledNotice } from "@/components/DeletionCancelledNotice";
import { getNavUser } from "@/services/supabase/permission";
import { toAuthUser } from "@/lib/auth/auth-user";
import { isPreLaunch } from "@/lib/pre-launch";
import type { Locale } from "@/i18n/locales";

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

export async function AppShell({
  locale,
  withFooter,
  children,
}: {
  locale: Locale;
  withFooter: boolean;
  children: React.ReactNode;
}) {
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
      lang={locale}
      data-theme="dark"
      suppressHydrationWarning
      className={`${cinzel.variable} ${lato.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="flex flex-col">
        <NextIntlClientProvider>
          <ThemeProvider>
            {preLaunch ? (
              <div className="flex flex-1 flex-col">{children}</div>
            ) : (
              <AuthProvider
                initialUser={initialUser}
                initialAvatar={initialAvatar}
                initialOrganizations={initialOrganizations}
              >
                {nav?.deletionCancelled && <DeletionCancelledNotice />}
                <div className="flex flex-1 flex-col">{children}</div>
                {withFooter && <Footer />}
                <BugReport />
                <WhatsNew />
              </AuthProvider>
            )}
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
