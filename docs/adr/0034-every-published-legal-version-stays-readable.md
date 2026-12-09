# 0034. Every published legal version stays readable

- Status: Accepted
- Date: 2026-12-09
- Issue: #670 (extends [0010](0010-legal-versions-are-dated-histories.md))

## Context

[0010](0010-legal-versions-are-dated-histories.md) records which version of
the Terms, Privacy Policy or Organizer Agreement someone accepted, as a date.
The wording behind that date was one component per language, edited in place
at every bump, so once a version was superseded the only record of what it
said was git history. That is weak evidence exactly where it matters: a
claw-back (Organizer Agreement clause 8) or a prize dispute turns on the
wording the organization accepted. The sensitive data consent statements
already keep every wording verbatim; the documents didn't.

## Decision

- **Each version's body is its own component**, under
  `src/components/legal/versions/<document>/<version>/`, one per language.
  `LEGAL_VERSIONS` (`versions/index.ts`) registers them by document and
  version. `LegalContent` renders a given version, the current one by default,
  and both the pages and the signup modals render through it, so there is one
  source of text.
- **Archived versions have their own URL.** `/terms/<version>`,
  `/privacy/<version>` and `/organizer-agreement/<version>` render a
  superseded version with a banner giving the dates it was in force and a
  link to the current one. They are `noindex`: search results should lead to
  the version in force. The current version's own URL redirects (307, not
  308, because it will be superseded) to the document's page, and an unknown
  version is a 404. The current page lists earlier versions at its foot.
  The pages render on request rather than at build time: they are cheap, and
  an unknown version is a 404 either way.
- **The archive can't fall behind the history.** `registry.test.ts` fails
  when an entry of `TERMS_HISTORY` or `ORGANIZER_AGREEMENT_HISTORY` has no
  registered body in every language, or when the registry holds a version the
  history doesn't list. The Privacy Policy is archived under the Terms'
  versions; a Terms bump that leaves the Privacy Policy unchanged registers
  the same component under the new key.
- **The accepted version links to its text** wherever it is shown:
  `AgreementGate`, the organization settings page and the admin payout
  review. A version with no archived body (wording from before the first
  recorded version) stays plain text. `acceptedLegalVersionPath` decides.

## Consequences

- Bumping a version means adding the history entry, copying the current
  body to a new `<version>/` folder and editing the copy, and registering it.
  The superseded folder is never edited again, except to fix a broken import.
  An archived body should not take its wording from values that can change
  later. `SUPPORT_EMAIL` is the one shared value the bodies import today.
- Until launch, every document stays at its first version, and a revision
  re-dates that single entry. That means renaming its folder and registry
  key; nothing is archived, because nobody has accepted the old date.
- Wording older than the first recorded version isn't archived; git history
  remains the record for it. Storing the text or a hash in the database, for
  tamper evidence beyond the deployed code, can come later.
