import { countryByCode } from "./countries";

const DIFFERS_FROM_IOC: Record<string, string | null> = {
  AS: null,
  BJ: null,
  CG: null,
  CK: null,
  CW: "CUR",
  FM: null,
  GB: null,
  GW: null,
  KP: null,
  LB: "LBN",
  MC: "MNC",
  TV: null,
  WS: null,
};

export function fideFederationCode(
  countryCode: string | null | undefined,
): string | null {
  const country = countryByCode(countryCode);
  if (!country) return null;
  return country.alpha2 in DIFFERS_FROM_IOC
    ? DIFFERS_FROM_IOC[country.alpha2]
    : country.ioc || null;
}
