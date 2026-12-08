import type { Metadata } from "next";
import Link from "next/link";
import "@/styles/globals.css";

export const metadata: Metadata = {
  title: "Page Not Found | MY Chess Tour",
};

export default function GlobalNotFound() {
  return (
    <html lang="en" data-theme="dark">
      <body className="flex min-h-screen flex-col">
        <main className="bg-bg-base flex flex-1 flex-col items-center justify-center gap-8 px-6 text-center">
          <span className="text-gold-bright text-6xl select-none" aria-hidden>
            ♞
          </span>
          <div className="flex flex-col items-center">
            <h1 className="text-gold-bright text-6xl">404</h1>
            <div className="divider-gold" />
            <h2>Page Not Found</h2>
          </div>
          <Link href="/" className="btn-primary w-fit px-8 py-3">
            Return Home
          </Link>
        </main>
      </body>
    </html>
  );
}
