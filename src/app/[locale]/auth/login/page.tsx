import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import LoginForm from "./_components/LoginForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.login");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ message?: string; redirectTo?: string }>;
}) {
  const { message, redirectTo } = await searchParams;
  const t = await getTranslations("Auth.login");
  const successMessage =
    message === "password-updated" ? t("passwordUpdated") : undefined;
  const infoMessage =
    message === "login-required" ? t("loginRequired") : undefined;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <LoginForm
        successMessage={successMessage}
        infoMessage={infoMessage}
        redirectTo={redirectTo}
      />
    </div>
  );
}
