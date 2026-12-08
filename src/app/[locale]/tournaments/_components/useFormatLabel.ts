import { useTranslations } from "next-intl";

const FORMATS = ["rapid", "blitz", "classical"] as const;

type Format = (typeof FORMATS)[number];

function isFormat(value: string): value is Format {
  return (FORMATS as readonly string[]).includes(value);
}

export function useFormatLabel(): (
  formatType: string | null | undefined,
) => string {
  const t = useTranslations("Chess");
  return (formatType) => {
    const key = formatType?.toLowerCase() ?? "";
    if (isFormat(key)) return t(`format.${key}`);
    if (!key) return "—";
    return key.charAt(0).toUpperCase() + key.slice(1);
  };
}
