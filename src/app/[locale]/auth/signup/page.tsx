import { Suspense } from "react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import SignUpForm from "./_components/SignUpForm";
import AuthCardSkeleton from "./_components/AuthCardSkeleton";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.signup");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function SignUpPage() {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <Suspense fallback={<AuthCardSkeleton rows={4} />}>
        <SignUpForm />
      </Suspense>
    </div>
  );
}
