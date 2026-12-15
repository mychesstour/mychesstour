# Search engines and Google Search Console

What search engines are allowed to see on each site, and the one-time Google Search Console setup that shows how Google crawls and lists the production site. Issue #647.

Search Console needs no code. Ownership is proved with a DNS record, and everything else is done in Google's dashboard. The site sends Google nothing: Search Console reports on Google's own crawling and search results, so the privacy policy doesn't change.

## What crawlers see

`src/app/robots.ts`, `src/app/sitemap.ts` and `withRobotsTag` in `src/proxy.ts` decide it per deploy. Only the production site is indexable (`isIndexableDeploy` in `src/lib/seo/indexing.ts`: `NEXT_PUBLIC_ENVIRONMENT=production`, and a host that doesn't start with `admin.` or `staging`).

| Deploy | `robots.txt` | `/sitemap.xml` | `X-Robots-Tag` |
| -- | -- | -- | -- |
| Production, pre-launch ([releases.md](./releases.md#pre-launch-mode)) | `Allow: /$`, `Disallow: /`: only the coming-soon page at `/` | Redirects to `/`, like every other path | none |
| Production, launched | `Allow: /` and `Sitemap: https://www.mychesstour.com/sitemap.xml` | The sitemap | none |
| Staging, previews, `admin.` hosts | `Allow: /`, no sitemap line | Served, but not advertised | `noindex, nofollow` on every response |

Staging allows crawling on purpose. A crawler has to fetch a page to see its `noindex` header, so a `Disallow` would hide the header, and a staging URL linked from somewhere could then be listed without its content.

The sitemap (`src/lib/seo/sitemap.ts`) lists the home page, `/changelogs`, `/organizations`, the three legal pages and every published tournament that isn't archived yet, each in `/en` and `/ms`. Each entry carries `hreflang` alternates for both languages, and tournaments carry `lastModified` from `updated_at`. It is cached for a day and refreshed when a tournament list change revalidates `TOURNAMENTS_LIST_TAG`.

## Setup (once)

Do this with the shared ops Google account, as for Sentry and PostHog, so ownership survives people changes.

### 1. Add a Domain property

1. Open [Google Search Console](https://search.google.com/search-console) and choose **Add property**.
2. Pick **Domain** (left), not *URL prefix*, and enter `mychesstour.com`. A Domain property covers every host (`www`, `staging`) and both `http` and `https`. That is how staging pages that slip into Google's index show up in the reports.
3. Google shows a TXT record, `google-site-verification=…`. Copy it and leave the dialog open.

### 2. Add the TXT record in Cloudflare

The zone is on Cloudflare ([infrastructure.md](./infrastructure.md#dns)).

1. Cloudflare dashboard → `mychesstour.com` → **DNS** → **Records** → **Add record**.
2. Type `TXT`, name `@`, content the whole `google-site-verification=…` value, TTL `Auto`.
3. Save. Leave the other TXT records on the apex as they are (SPF and Zoho's verification). A name can hold several TXT records.

If Search Console offers to set it up through Cloudflare for you (Domain Connect), that adds the same record.

### 3. Verify

1. Back in Search Console, choose **Verify**. Cloudflare publishes the record within a minute or two. If verification fails, check with `nslookup -type=TXT mychesstour.com 1.1.1.1` and try again later.
2. **Keep the record for good.** Google re-checks it from time to time and removes ownership if it's gone.
3. Add the record to the table in [infrastructure.md](./infrastructure.md#records), with its purpose: *Google Search Console ownership (#647)*.

### 4. Users

**Settings → Users and permissions**: the ops account stays the only **Owner**. Add developers as **Full** users. Google emails the owners and full users when it finds a problem (crawl errors, a sudden drop in indexed pages, manual actions).

Until launch there is nothing more to do. Google sees only the coming-soon page, and the reports stay nearly empty.

## At launch

After the release that turns pre-launch mode off is live:

1. Check `https://www.mychesstour.com/robots.txt`: it allows `/` and ends with the `Sitemap:` line.
2. Search Console → **Sitemaps** → submit `https://www.mychesstour.com/sitemap.xml`. Within a day its status should be **Success**, with the discovered pages counted. A **Couldn't fetch** status usually means the sitemap route failed: open the URL in a browser and check Sentry.
3. Optional, to speed up the first crawl: **URL inspection** → `https://www.mychesstour.com/en` → **Request indexing**. Repeat for `/ms`.

## Day to day

- **Indexing → Pages** explains why a URL isn't listed. Expect `/en/my/...`, `/en/settings` and other signed-in pages to show as redirected or excluded. If a published tournament is missing, inspect its URL.
- **Performance** shows search queries, clicks and positions. Filter by page containing `/ms/` to see the Malay pages on their own.
- **A staging URL in Google's results.** Check that the page sends `X-Robots-Tag: noindex, nofollow` (`curl -sI <url>`). Then use **Removals** → **New request** to hide it quickly. Google drops it for good once it re-crawls the page and sees the header.
- **A new public page** goes into the sitemap through `SITEMAP_STATIC_PATHS` in `src/lib/seo/sitemap.ts`. Signed-in and admin pages stay out.
