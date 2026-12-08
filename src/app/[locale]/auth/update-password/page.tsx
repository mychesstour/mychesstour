import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import UpdatePasswordForm from "./_components/UpdatePasswordForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.updatePassword");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default function UpdatePasswordPage() {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <UpdatePasswordForm />
    </div>
  );
}
