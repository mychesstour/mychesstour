import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import ApplyForm from "./_components/ApplyForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgApply");
  return { title: t("metaTitle") };
}

export const dynamic = "force-dynamic";

export default async function OrganizerApplyPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(
      await localePath(
        "/auth/login?redirectTo=/organizations/apply&message=login-required",
      ),
    );
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-2xl px-6 py-10 md:px-10">
        <ApplyForm />
      </main>
    </div>
  );
}
