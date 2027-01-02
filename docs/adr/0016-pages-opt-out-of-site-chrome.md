# 0016. Pages opt out of site chrome

- Status: Accepted
- Date: 2026-11-21
- Issue: #643, #675
- Update (2026-12-10): `HideOnAdmin` is gone since #892. `/admin` sits
  outside `[locale]` with a root layout of its own (`src/app/admin/layout.tsx`),
  which renders `AppShell` (`src/app/components/AppShell.tsx`) with
  `withFooter={false}`. The `data-no-footer` rule stands.
- Update (2026-12-29): the 404 page also keeps the "What's new" dialog away
  (#1230), by rendering `QuietWhatsNew` (`src/components/whats-new-quiet.tsx`).
  The dialog traps focus and records the release as seen, so hiding it with CSS
  isn't enough. It shows on the next page instead.
- Update (2027-01-02): the admin console doesn't show the site navbar any more
  (#1316). Its layout renders `AdminShell`, a sidebar with every admin section
  and a link back to the site, so an admin page renders only its own content.
- Update (2027-01-02): the signed-in player pages (`/my`, `/profile` and
  `/settings`) show neither the navbar nor the footer (#1320). Their shell and
  `AdminShell` are both `DashboardShell` (`src/components/DashboardShell.tsx`),
  which marks itself with `data-no-footer`. Its sidebar is as tall as the
  screen, so a footer would end up beside it.
- Update (2027-01-02): every page under `/my/organizations/[orgId]` uses the
  same shell (#1321), from the layout in that folder. An organization's
  application pages (`/my/organizations/applications`) keep the navbar.

## Context

The root layout renders the navbar and footer for every route, but it can't
tell a 404 from any other path, and the platform admin console is an internal
tool whose staff have no use for public site chrome.

## Decision

- A page that shouldn't show the footer marks itself with `data-no-footer`,
  as the 404 page does, and CSS hides the footer (`src/components/Footer.tsx`).
  CSS rather than a client-side check, so the footer never flashes in before
  being removed.
- `HideOnAdmin` (`src/components/HideOnAdmin.tsx`) wraps chrome that has no
  place under `/admin`. Its children stay server-rendered; it only decides
  whether to show them.

## Consequences

- Hiding chrome is the page's decision, made in the page, not a list of paths
  kept in the layout.
