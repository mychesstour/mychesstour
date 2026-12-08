import { useTranslations } from "next-intl";
import { CHANGE_GROUPS, type ChangelogEntry } from "@/lib/changelog";

export function ChangelogChanges({
  entry,
  headingLevel: Heading = "h3",
}: {
  entry: ChangelogEntry;
  headingLevel?: "h3" | "h4";
}) {
  const t = useTranslations("Changelog.groups");
  return (
    <div className="space-y-4">
      {CHANGE_GROUPS.map(({ key }) => {
        const items = entry[key];
        if (!items?.length) return null;
        return (
          <section key={key}>
            <Heading className="font-cinzel text-gold-muted mb-2 text-xs font-semibold tracking-widest uppercase">
              {t(key)}
            </Heading>
            <ul className="font-lato text-text-secondary list-disc space-y-1 pl-5 text-sm leading-relaxed">
              {items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
