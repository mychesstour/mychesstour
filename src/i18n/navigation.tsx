"use client";

import NextLink from "next/link";
import { useRouter as useNextRouter } from "next/navigation";
import { createNavigation } from "next-intl/navigation";
import { type ComponentProps, useMemo } from "react";
import { isUnlocalizedPath } from "./paths";
import { routing } from "./routing";

const intl = createNavigation(routing);

export const { usePathname, getPathname } = intl;

type LinkProps = ComponentProps<typeof intl.Link>;

function rawHref(href: LinkProps["href"]): string | null {
  return typeof href === "string" && isUnlocalizedPath(href) ? href : null;
}

export function Link({ href, locale, ...rest }: LinkProps) {
  const raw = rawHref(href);
  if (raw !== null) return <NextLink href={raw} {...rest} />;
  return <intl.Link href={href} locale={locale} {...rest} />;
}

export function useRouter() {
  const localized = intl.useRouter();
  const next = useNextRouter();
  return useMemo(
    () => ({
      ...localized,
      push: (...args: Parameters<typeof localized.push>) => {
        const raw = rawHref(args[0]);
        return raw === null ? localized.push(...args) : next.push(raw);
      },
      replace: (...args: Parameters<typeof localized.replace>) => {
        const raw = rawHref(args[0]);
        return raw === null ? localized.replace(...args) : next.replace(raw);
      },
    }),
    [localized, next],
  );
}
