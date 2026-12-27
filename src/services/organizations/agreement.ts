export const AGREEMENT_ACCEPTANCES_EMBED =
  "agreements:organizer_agreement_acceptances(version, accepted_at)";

export interface AgreementAcceptance {
  version: string;
  accepted_at: string;
}

export function latestAgreement(
  rows: AgreementAcceptance[] | null | undefined,
): AgreementAcceptance | null {
  return (rows ?? []).reduce<AgreementAcceptance | null>(
    (latest, row) => (!latest || row.version > latest.version ? row : latest),
    null,
  );
}
