function nameTokens(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function matchesFideName(
  firstName: string,
  lastName: string,
  fideName: string,
): boolean {
  const fideSet = new Set(nameTokens(fideName));
  if (fideSet.size === 0) return false;
  const stored = [...nameTokens(firstName), ...nameTokens(lastName)];
  if (stored.length === 0) return false;
  return stored.every((token) => fideSet.has(token));
}
