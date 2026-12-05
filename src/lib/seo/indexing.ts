import type { Metadata } from "next";

export const NOINDEX: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: false,
};

export const NOINDEX_HEADER = "noindex, nofollow";

export function isIndexableDeploy(
  host: string,
  environment: string | undefined = process.env.NEXT_PUBLIC_ENVIRONMENT,
): boolean {
  return (
    environment === "production" &&
    !host.startsWith("admin.") &&
    !host.startsWith("staging")
  );
}
