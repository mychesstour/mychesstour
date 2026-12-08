import type { Metadata } from "next";
import { NOINDEX } from "@/lib/seo/indexing";

export const metadata: Metadata = {
  robots: NOINDEX,
};

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
