const WORD = /[\p{L}\p{M}]+/gu;
const DELIBERATE_CAPITALS = /^(?:\p{Lu}[\p{Ll}\p{M}]+)+$/u;
const SPLIT_BY_APOSTROPHE = /[\p{L}\p{M}]['’]$/u;
const SURNAME_PREFIX = /(?<![\p{L}\p{M}])[dlo]['’]$/iu;

export function normalizePersonName(name: string): string {
  return name
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(WORD, (word, offset: number, whole: string) => {
      if (DELIBERATE_CAPITALS.test(word)) return word;
      const before = whole.slice(0, offset);
      if (SPLIT_BY_APOSTROPHE.test(before) && !SURNAME_PREFIX.test(before)) {
        return word.toLowerCase();
      }
      const [first, ...rest] = word;
      return first.toUpperCase() + rest.join("").toLowerCase();
    });
}
