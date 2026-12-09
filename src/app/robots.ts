import { headers } from "next/headers";
import { MetadataRoute } from "next";
import { isPreLaunch } from "@/lib/pre-launch";
import { isIndexableDeploy } from "@/lib/seo/indexing";
import { siteOrigin } from "@/i18n/urls";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const headersList = await headers();
  const host = headersList.get("host") || "";

  if (!isIndexableDeploy(host)) {
    return {
      rules: { userAgent: "*", allow: "/" },
    };
  }

  if (isPreLaunch()) {
    return {
      rules: { userAgent: "*", allow: "/$", disallow: "/" },
    };
  }

  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: `${siteOrigin()}/sitemap.xml`,
  };
}
