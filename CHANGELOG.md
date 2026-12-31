# Changelog

All notable changes to blogonCF are documented here. Versions follow Semantic Versioning.

## [1.2.16] - 2026-12-31

- Update KaTeX to 0.19.4 and verify inline and display equations in desktop and mobile browsers.
- Update the ESLint dependency js-yaml to 4.3.3 and recheck the full audit after dependency changes.

## [1.2.15] - 2026-12-30

- Require Node.js 22.19.0 or later for the updated Cloudflare development tools.
- Send titles, favicons and link previews in the initial document head with Vinext 0.2.
- Keep automatic table of contents expansion separate from the reader's saved choice.

## [1.2.14] - 2026-12-30

- Reuse small versioned tab and tool icons on warm document renders. Keep the first render independent of image downloads.
- Share identical in-flight Notion reads and stop optional child metadata lookups on throttling.
- Keep the original first article chunk and batch more text on fast continuations. Preserve per-request authorization and the original limits for heavy content.

## [1.2.13] - 2026-12-30

- Preserve the upstream cooldown when reading a child page's body or outline fails after its parent has been checked. The reader can now resume without resubmitting a password.

## [1.2.12] - 2026-12-30

- Keep attachment names and long inline code inside the article column. Hide signed URLs from attachment labels.
- Open Google Maps share links with a map card and provide a source link for other embeds.
- Reserve space for offscreen photos, share concurrent Notion metadata reads and retry transient media failures. Keep media access checks per request.
- Respect Notion cooldowns on article and chapter reads without replaying password submissions.

## [1.2.11] - 2026-12-30

- Load a single responsive camera texture and synchronize the S3 intro with image decoding. Respect reduced motion, early skip, and slow or missing assets.
- Defer the word cloud, reuse navigation from a warm homepage, and shorten the transition to a single article navigation.
- Share Post and Page rendering, restore password prompts for protected Pages, and support explicit retries after a failed first read.
- Reuse complete chapter outlines and open ancestors, cancel stale requests on navigation, and avoid duplicate pagination when jumping between chapters.
- Cover desktop and mobile intro playback, search, reader history, and interrupted loads in browser tests.

## [1.2.10] - 2026-12-09

- Preserve the search index and sync cursor when Notion returns a row without a page ID.

## [1.2.9] - 2026-12-09

- Stop on repeated Notion block cursors and report omitted child blocks at the read limit.

## [1.2.8] - 2026-12-09

- Retry malformed Notion block and search responses before using their content.

## [1.2.7] - 2026-12-09

- Keep Notion index reads and writes scoped to one data source throughout each refresh.
- Remove failed index entries when their Notion pages move to another data source.

## [1.2.6] - 2026-12-09

- Validate Notion query responses before applying index updates.
- Share data-source pagination and stop when Notion repeats a cursor.

## [1.2.5] - 2026-12-08

- Update Next.js, React, React DOM, and React Server Components to patched releases.
- Refresh vulnerable cross-spawn and ws transitive dependencies.

## [1.2.4] - 2026-12-08

- Scope content-index cleanup to its Notion data source.
- Reuse in-flight word-cloud requests after closing and reopening the dialog.
- Clarify README deployment and local development steps.

## [1.2.3] - 2026-11-07

- Smooth the final landing motion of pile and drift word clouds.

## [1.2.2] - 2026-11-06

- Applied the word-cloud color palette to the city list in light and dark themes.

## [1.2.1] - 2026-11-06

- Give pile and drift separate, measured gravity-style layouts with limited overlap and responsive, accessible scrolling.

## [1.2.0] - 2026-11-06

- Added a city list extracted from published article titles and bodies using an attributed GeoNames snapshot, with related-article links and simplified/traditional aliases.
- Let pile and drift words fall and settle with staggered motion, while respecting reduced-motion settings.
- Share one segmentation pass between city recognition and word frequency analysis.

## [1.1.9] - 2026-11-06

- Tightened the pile and drift word-cloud layouts across desktop, tablet, and mobile without adding a layout dependency.
- Improved readability of smaller words and added responsive interaction coverage for both layouts.

## [1.1.8] - 2026-11-06

- Restored the v1.1.5 homepage introduction animation.
- Display Notion-uploaded link icons through a stable, restricted same-origin image endpoint, alongside existing emoji support.

## [1.1.7] - 2026-11-06

- Restored a visible, stepped aperture animation inside the rangefinder lens, aligned with the camera movement.

## [1.1.6] - 2026-11-06

- Refined the home-page rangefinder intro with restrained camera movement, a subtle lens reflection and exposure, and a gentle transition into the site.

## [1.1.5] - 2026-11-05

- Reuse the Chinese word segmenter and normalized search text while cached public documents remain in memory.
- Update the development toolchain's undici dependency to address security advisories.

## [1.1.4] - 2026-10-23

### Fixed

- Search and word-cloud feature switches now stop content reads before metadata or corpus work starts.
- Upstream configuration and metadata failures return structured, uncached API errors instead of escaping the request handler.
- Homepage memory-cache hits skip configuration resolution; memory and edge snapshots include the configured content source in their keys.
- Excluded transient Playwright output from lint traversal to prevent cleanup races.

### Security

- Upgraded Next.js and its ESLint configuration to 16.4.1, Vite to 8.2.4, and KaTeX to 0.18.2 for published security fixes.

### Verification

- Added runtime regressions for disabled features, metadata failures, and homepage cache isolation across content sources.

## [1.1.3] - 2026-10-17

### Improved

- Added shared per-IP limits to public media, child-page, and database reads before they can fan out to Notion.
- Made long-directory failures resumable from the sidebar without forcing a page reload.
- Let the homepage edge cache return before reading Notion configuration, and added a 15-second metadata-only snapshot for search and word-cloud visibility filtering.

### Verification

- Added regression coverage for read limits, metadata-only cache reuse, and homepage edge hits across Worker isolates.

## [1.1.2] - 2026-10-13

### Fixed

- Unified password protection for Post and Page bodies, children, databases, media, and SSR. Unlock sessions now bind the canonical page ID and current password.
- Revalidated publication/password metadata before returning public content snapshots. Search and word cloud filter stale indexes against current public metadata; readers receive no-store responses.
- Stopped automatic continuation requests after a failure and added explicit retry controls. Removed duplicate HTML preloads while retaining the article-opening animation.
- Recovered failed empty search-index entries during incremental and full synchronization.
- Added child-database pagination and on-site entry navigation, published Notion cross-links, inline equations, and safe YouTube/Vimeo players with source links.
- Separated long-article heading indexing from the first body response, bounded each directory batch, and retained progress when D1 checkpoint storage is unavailable.
- Updated vulnerable dependencies. A narrowly scoped, expiring exception remains for the unpatched build-time braces advisory.

### Verification

- Added runtime regression tests for protected Pages, credential rotation, cache revocation, index recovery, continuation failures, database pagination, formulas, videos, and navigation restoration.

## [1.1.1] - 2026-10-07

### Improved

- Disabled separately metered Workers Caching and explicitly retained free asset-first routing and the application Cache API.
- Public search and article chunks now reuse browser HTTP caching; private articles avoid speculative document preloads.
- Public API cache keys ignore tracking parameters; expired rate-limit rows are cleaned daily instead of every 15 minutes.

### Security

- Added shared D1 limits for expensive cache-miss APIs, HTTPS redirects, HSTS, and secure production unlock cookies.
- Private content, sessions, and protected media remain excluded from shared caches.

## [1.1.0] - 2026-09-30

### Added

- Incremental Notion content-index refresh every 15 minutes and external RSS refresh every hour.
- A dedicated content-index synchronization module that separates D1 cursor and reconciliation logic from Worker request routing.
- A single Cron Trigger schedules all maintenance jobs to fit Cloudflare Free account limits.
- Release notes and documented semantic-versioning, deployment, and rollback practices.

### Improved

- Daily reconciliation remains responsible for removing deleted, archived, and unpublished posts from the public search index.
- Long home-page article lists defer off-screen card rendering while preserving their layout and existing opening transitions.
- README performance and content freshness guarantees now match the configured schedules.
