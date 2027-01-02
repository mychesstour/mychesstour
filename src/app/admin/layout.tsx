import type { Metadata } from "next";
import { AppShell } from "@/app/components/AppShell";
import { NOINDEX } from "@/lib/seo/indexing";
import AdminShell from "./_components/AdminShell";

export const metadata: Metadata = {
  title: {
    default: "Admin",
    template: "%s | MY Chess Tour",
  },
  applicationName: "MY Chess Tour",
  robots: NOINDEX,
  icons: {
    icon: "/mct-logo-square-light.svg",
  },
};

export default function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <AppShell locale="en" withFooter={false}>
      <AdminShell>{children}</AdminShell>
    </AppShell>
  );
}
