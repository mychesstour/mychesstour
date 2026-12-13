const E164_RE = /^\+[1-9][0-9]{6,14}$/;

const TWO_DIGIT_COUNTRY_CODES = new Set([
  "20",
  "27",
  "30",
  "31",
  "32",
  "33",
  "34",
  "36",
  "39",
  "40",
  "41",
  "43",
  "44",
  "45",
  "46",
  "47",
  "48",
  "49",
  "51",
  "52",
  "53",
  "54",
  "55",
  "56",
  "57",
  "58",
  "60",
  "61",
  "62",
  "63",
  "64",
  "65",
  "66",
  "81",
  "82",
  "84",
  "86",
  "90",
  "91",
  "92",
  "93",
  "94",
  "95",
  "98",
]);

const KEEPS_TRUNK_ZERO = new Set(["39"]);

export function normalizePhone(raw: string): string | null {
  const compact = raw.trim().replace(/[\s\-().]/g, "");
  return E164_RE.test(compact) ? compact : null;
}

export function composePhone(
  countryCode: string,
  number: string,
): string | null {
  const typed = number.trim();
  const code = countryCode.replace(/\D/g, "");
  if (!typed && !code) return null;
  if (typed.startsWith("+") || !code) return typed;
  const digits = typed.replace(/\D/g, "");
  const national = KEEPS_TRUNK_ZERO.has(code)
    ? digits
    : digits.replace(/^0/, "");
  return `+${code}${national}`;
}

export function splitPhone(phone: string | null): {
  countryCode: string;
  number: string;
} {
  if (!phone || !E164_RE.test(phone)) {
    return { countryCode: "", number: phone ?? "" };
  }
  const digits = phone.slice(1);
  const length = /^[17]/.test(digits)
    ? 1
    : TWO_DIGIT_COUNTRY_CODES.has(digits.slice(0, 2))
      ? 2
      : 3;
  return { countryCode: digits.slice(0, length), number: digits.slice(length) };
}
