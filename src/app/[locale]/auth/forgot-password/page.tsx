import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import ForgotPasswordForm from "./_components/ForgotPasswordForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.forgot");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const t = await getTranslations("Auth.forgot");
  const initialError = error === "invalid_link" ? t("invalidLink") : null;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <ForgotPasswordForm initialError={initialError} />
    </div>
  );
}
