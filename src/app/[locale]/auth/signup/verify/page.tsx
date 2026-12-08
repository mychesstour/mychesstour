import { Suspense } from "react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import VerifyForm from "../_components/VerifyForm";
import AuthCardSkeleton from "../_components/AuthCardSkeleton";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.verify");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default function SignUpVerifyPage() {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <Suspense fallback={<AuthCardSkeleton rows={1} />}>
        <VerifyForm />
      </Suspense>
    </div>
  );
}
