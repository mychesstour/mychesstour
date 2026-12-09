import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { JSX } from "react";
import type { BankAccountStatus } from "@/services/payouts/bank-account";

interface Props {
  organizationId: string;
  bankAccount: { status: BankAccountStatus; rejection_reason: string | null } | null;
}

export default function BankAccountNotice({
  organizationId,
  bankAccount,
}: Props): JSX.Element | null {
  const t = useTranslations("OrgDashboard.bank");
  const settingsHref = `/my/organizations/${organizationId}/settings`;

  if (!bankAccount) {
    return (
      <section className="border-warning/40 bg-warning/10 mb-8 rounded-md border p-5">
        <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
          {t("noneHeading")}
        </h2>
        <p className="font-lato text-text-secondary mb-4 text-sm">
          {t("noneBody")}
        </p>
        <Link href={settingsHref} className="btn-primary rounded-md">
          {t("add")}
        </Link>
      </section>
    );
  }

  switch (bankAccount.status) {
    case "verified":
      return null;

    case "rejected":
      return (
        <section className="border-danger-border bg-danger-bg mb-8 rounded-md border p-5">
          <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
            {t("rejectedHeading")}
          </h2>
          <p className="font-lato text-text-secondary mb-4 text-sm">
            {bankAccount.rejection_reason || t("rejectedBody")}
          </p>
          <Link href={settingsHref} className="btn-primary rounded-md">
            {t("update")}
          </Link>
        </section>
      );

    case "name_mismatch":
      return (
        <section className="border-warning/40 bg-warning/10 mb-8 rounded-md border p-5">
          <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
            {t("mismatchHeading")}
          </h2>
          <p className="font-lato text-text-secondary mb-4 text-sm">
            {t("mismatchBody")}
          </p>
          <Link href={settingsHref} className="btn-primary rounded-md">
            {t("review")}
          </Link>
        </section>
      );

    case "pending":
      return (
        <section className="border-border bg-bg-raised mb-8 rounded-md border p-5">
          <p className="font-lato text-text-secondary text-sm">
            {t.rich("pendingBody", {
              link: (chunks) => (
                <Link href={settingsHref} className="modal-trigger-link">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </section>
      );
  }
}
