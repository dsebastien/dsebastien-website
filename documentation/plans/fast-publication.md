# Fast publication: design note (issue 232, points 10 to 13, and issue 224)

A note for a decision of the author. It compares four ways to make a publication fast, and two ways to keep the search. Nothing here is built.

How to read the numbers: a number with a source is a fact (the issue, the code or a cited page). A number marked "(estimate)" is an estimate, and the text says what it comes from. The issues 224 and 232 hold the measures; this note does not repeat the whole inventory.

## 1. The problem

Today every deploy builds and deploys the whole site, whatever the publication changed (issue 232, inventory of 2026-12-08):

| Fact                                              | Value                                                    | Source                                                                    |
| ------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| Pages of a release                                | 27,391 HTML pages, 1,434 MB                              | issue 232                                                                 |
| Files of a release                                | 74,045 files, 1,627 MB                                   | issue 232                                                                 |
| Markdown forms                                    | 20,802 files, 68 MB                                      | issue 232                                                                 |
| Full-text index (Pagefind)                        | 23,075 files, 61 MB, made from scratch in 116 s          | issue 232                                                                 |
| Rendering of the pages                            | 318 s, about 11.6 ms per page, about 1.5 cores           | issue 232                                                                 |
| Dry run of a deploy, start to end                 | 681 s                                                    | issue 232                                                                 |
| Wait between the push and the start of the deploy | 7.8 min (the refresh of the lists)                       | issue 232                                                                 |
| From the click to the site online                 | about 20 min                                             | issue 232                                                                 |
| Limit of the host                                 | 100,000 static files per Worker version, 25 MiB per file | Cloudflare limits page, `HOST_LIMITS` of `apps/site/worker/deployment.ts` |

The target is the experience of Obsidian Publish (issue 224): the author ticks notes, clicks Publish, sees each note go online, updated or removed, and clicks Close. One note online in less than a minute. The time of a publication follows the size of the change, not the size of the site.

Phase A of issue 232 (the quick wins: the deploy starts right after the push, pages in parallel, lower priority, kept caches, a Defender exclusion) is decided and comes first. This note is phase B: it changes the design. Phase A stays useful in every option below, because a full build stays possible on demand.

## 2. Terms of this note

These terms are new. They join `GLOSSARY.md` only for the option that the author chooses.

| Term             | Meaning                                                                                                                                                                                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site model       | What the build knows about all published notes, without HTML: for each note its title, description, dates, type, tags, words, links, backlinks with their sentences, related notes, neighbors, signals and ad. Today it lives in memory only, in `publishedSite()` of `apps/site/src/published-site.ts`. |
| Page data        | For one page, the exact values that the page shows, taken from the site model: for a note page its markup, header, properties, the first 50 backlinks, the related notes, the neighbors with their degree, the signals. For a type hub page, its 100 notes.                                              |
| Input hash       | The hash of the page data of a page, with the version of the code. Two releases give a page the same input hash only when the page shows the same thing.                                                                                                                                                 |
| Touched page     | A page whose input hash differs from the one of the live release, or that is new or gone.                                                                                                                                                                                                                |
| Release manifest | The list of the pages, the Markdown forms and the data files of a release, each with its hash. The resolver map can hold it.                                                                                                                                                                             |

## 3. Why one note touches many pages

The note page is not the only page that a publication changes. The code shows these links between pages (facts from the code, counts as estimates):

| A change of a note                                          | Changes the pages of                                                                                                                                                                                                                                                                                    | Source in the code                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Any change of its text                                      | its note page, its Markdown form, the recent list `updated` and its type filter, the home page (the date of the last update), its sitemap file, the index for agents of its type, its search records                                                                                                    | `recent.ts`, `home.ts` (`statsLine`), `sitemaps.ts`, `llms.ts` |
| A new note, or an unpublished one                           | also the type hub pages after its place (100 notes per page, `LIST_PAGE_SIZE`), its tag pages after its place, the recent list `added` (1,000 notes, `RECENT_NOTES`), the home counts, the library, the folder tree data, the global graph data file, the part of the resolver map of each of its paths | `lists.ts`, `recent.ts`, `generated-pages.ts`, `map-parts.ts`  |
| A new or removed link                                       | the page of the target (its backlinks, `backlinksOf`), and the backlinks page of a note with more than 50 backlinks                                                                                                                                                                                     | `backlink-list.ts`, `rendering/backlinks.ts`                   |
| A new note, or an unpublished one, that other notes link to | every page that links to it: a link becomes plain text or the reverse (business rule 5)                                                                                                                                                                                                                 | `rendering/page.ts`                                            |
| Any change of links                                         | the local graph of every page that shows one of its neighbors: the page writes the degree of each neighbor (`data-graph-degree={neighbor.degree}`)                                                                                                                                                      | `components/LocalGraph.astro`                                  |
| Any change of tags, links or words                          | the related notes of other notes, when their list of 6 changes                                                                                                                                                                                                                                          | `related.ts`                                                   |
| A new title or description                                  | another note whose title or description now is shared (no two pages share one)                                                                                                                                                                                                                          | `page-titles.ts`, `descriptions.ts`                            |

Invented example: a new note "Compost" with 10 links and 5 tags. It touches about 50 to 300 pages (estimate: 1 note page, about 10 target pages, about 30 list pages, a few related lists, the home page and the data files). When one of its links goes to a hub note with 1,000 neighbors, the degree of that hub changes, and the 1,000 pages that show the hub in their local graph change too. One link can touch thousands of pages.

Two consequences:

1. Rules written by hand ("a new note touches its hub and its tags") miss cases. The safe way is the input hash: compute the page data of every page from the site model, and take the pages whose hash changed. Computing page data is much cheaper than rendering HTML: it is the same work as `publishedSite()` does today, without the 27,391 renders.
2. The degree of the neighbors in the note page is the largest fan-out. It can move to the data that the local graph loads after the page shows (decision 3). The weights of the related notes use the number of notes (`ln(N / ...)`), but the input hash holds the list that the page shows, not the weights: a page is touched only when its list of 6 really changes.

## 4. The options

### A. Incremental build

The build renders only the touched pages, keeps the other files of the last release, and uploads only what changed.

- Can Astro do it? Partly. Astro 7.2 added an experimental flag, `experimental.incrementalBuild` (the site uses Astro 7.4.12). A page of `getStaticPaths()` that returns a `cacheKey` is skipped when its key did not change; a change of a component or of an imported file renders the pages that use it again; a change of the configuration or of the packages renders all. The input hash is the right `cacheKey`.
- The limits of that flag, from its page: the cache is off when `build.concurrency` is above 1, so it conflicts with quick win 2 (pages in parallel); the output folder is emptied at each build and the skipped pages are copied back from the cache (about 74,000 files, which the real-time scan of Defender slows, issue 232); `getStaticPaths()` still runs for every page, so the whole site model is still made at each build.
- Astro does not know the dependencies between pages: `getStaticPaths()` must give them through the `cacheKey`. So A needs the site model and the input hashes of section 2. It needs no renderer outside Astro.
- The integrations at the end of the build read the whole output today and must change: the page policy reads every page (`writePagePolicy`), Pagefind indexes every page, `site-checks` holds every page, the resolver map is written whole. Each one must work on the touched pages and keep the rest.
- The upload: Cloudflare asks only for the files whose hash it does not have (direct upload of static assets), but wrangler reads and hashes all 74,045 files first (22 s in the dry run, and much more with Defender). A cache of the hashes (path, size, time, hash) removes that read.
- One release is still one Worker version and one switch (BUILD-07).

### B. The plugin renders the note page

The plugin renders the HTML of each published note with shared code, and uploads it with the note. The build then makes only the lists, the indexes and the data files.

- The plugin knows the vault, not the site. A note page shows the backlinks, the related notes, the neighbors and the unique titles of other notes (section 3). So the plugin cannot render a correct page without the site model, and a publication of one note must also render the pages of other notes that the plugin did not touch.
- The site build still runs for the lists, so B gains little against A.
- Business rule 17 and ADR 0009: the publishing logic exists in TypeScript and in Rust, and the Rust command line program publishes with Obsidian closed. The Rust program would need the renderer of the site (Astro, remark, Pele, temml), or the HTML would be an output outside the canonical form. Both break the parity rule or make it much more expensive.
- The HTML would go into the content store, whose git history keeps every version (ADR 0006): about 58 KB per page and per change.
- B is not recommended (decision 1).

### C. Pages on request in the Worker

The Worker makes a page on the first request from its page data in the object storage (R2), and keeps the answer until the page data changes. A publication uploads only Markdown, page data and small data files.

- The renderer: the same Astro components, in on-request rendering. The Cloudflare adapter of Astro renders pages on request in a Worker, lets some pages be prerendered and others not, and accepts our own Worker entry, so the resolver and `siteHandler` stay in front. No second renderer is written.
- What the Worker does not do: it does not parse Markdown. The markup of a note (the output of `markdownProcessor()`, with Mermaid made by Pele and math by temml) depends on the note only; links are marks that the page step resolves (`rendering/page.ts`). The machine that publishes makes the markup of the changed notes, as today, and uploads it. The Worker only assembles: markup, marks resolved from the page data, components. Its CPU per page stays small (estimate: under 10 ms, from 11.6 ms per page of the build, which also includes the work of the site model).
- The machine still computes the site model and the page data, then uploads the page data of the touched pages. No Astro build runs for a publication.
- Where the data lives: R2, not KV. R2 is strongly consistent, also for a delete; KV can take 60 seconds or more to show a change elsewhere, which breaks a takedown (rule 16) and the switch of a release.
- The switch stays one Worker version per release (BUILD-07): the version names its release manifest in R2 and keeps the static assets of the last version (`keep_assets`). No byte of code is uploaded again, revert stays `bun run deploy:revert`, and no request reads a pointer.
- The cache: the Cache API of the Worker, with the input hash of the page in the key. A page that did not change stays cached across releases; a changed page gets a new key; a removed path is in no manifest, so its old entry is never read. No purge is needed. The Cache API keeps its entries in one data center only, so each data center renders a page one time.
- Lists, sitemaps, the resolver map and the index for agents: their page data is updated per change. The generated pages render on request too.

### D. A mix: note pages on request, an incremental build for the rest

The note pages and the Markdown forms are made as in C. The generated pages (about 6,600 pages: type hubs, tag pages, recent lists, backlinks pages, home) and the data files come from an incremental Astro build on the machine, as in A.

- D moves the 20,800 note pages and 20,802 Markdown forms out of the static files: the release drops from 74,045 files to about 32,400 (estimate, with Pagefind), far under the limit of 100,000.
- Every publication of a new note still touches list pages, so D still runs Astro at each publication, with its fixed cost.
- D is a good step on the way to C, not a good end state.

## 5. Time of a publication

Estimates for an end state of each option, from the start of the deploy to the switch. They come from the measured steps of issue 232 (11.6 ms per page, 9 s of bundles, 80 s of content sync with a cold cache, 116 s of Pagefind, 22 s of wrangler), from the checks of the live record (at least 3 reads 1 s apart, `LIVE_CHECKS`), and from the fan-out of section 3. "Settings change" is a change of the configuration of the content store or of the code that touches every page.

|                          | 1 note                                        | 100 notes                                      | Settings change                                                                                                                                  |
| ------------------------ | --------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Today (measured)         | about 20 min from the click                   | about 20 min (estimate: the build is the same) | about 20 min                                                                                                                                     |
| After phase A (estimate) | 4 to 7 min                                    | 4 to 7 min                                     | 4 to 7 min                                                                                                                                       |
| A (estimate)             | 1.5 to 3 min                                  | 2 to 5 min                                     | a full build: as after phase A                                                                                                                   |
| B (estimate)             | no better than A, plus the render in Obsidian | no better than A                               | every page rendered in Obsidian: worse than today                                                                                                |
| C (estimate)             | 20 to 45 s                                    | 40 to 90 s                                     | code only: one Worker version (under 1 min), pages render again at their first request; page data of every note: 2 to 5 min of upload, no render |
| D (estimate)             | 45 to 90 s                                    | 1 to 2 min                                     | as C for the note pages, an Astro build of about 6,600 pages for the rest                                                                        |

What the estimates of A hold: the seal check and the fetch (14 s, measured), the site model in `getStaticPaths()` (10 to 30 s, estimate), the copy back of the skipped pages (10 to 60 s, estimate, depends on Defender), the render of 50 to 2,000 touched pages (1 to 25 s, from 11.6 ms per page), the end integrations on the touched pages (a few seconds, estimate), the search (30 to 116 s with Pagefind, a few seconds with a search in D1), the upload with a cache of the hashes and the switch (10 to 40 s, estimate). The target of one minute is out of reach for A with Pagefind, and near it with a search in D1.

What the estimates of C hold: the seal check and the fetch (14 s), the site model kept from the last release and updated (5 to 20 s, estimate), the markup of the changed notes (under 1 s per note, estimate), the upload of the page data of the touched pages to R2 (1 to 20 s, estimate, with parallel requests; the REST API of R2 has a rate limit, issue 60), the search update and the switch (5 to 15 s, estimate).

## 6. What runs where, and the second device

|       | On the machine that publishes                               | What a second device (the Linux machine) needs                                                                                                 |
| ----- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Today | the whole build (up to 9.2 GB of memory) and the deploy     | bun, the clone of the site code for deploys, a copy of the content store, the attachment folder, the target file, the token                    |
| A     | the site model and the render of the touched pages          | the same, plus the cache of the last build (about 1.6 GB, estimate) or one full build before the first fast publication                        |
| B     | the render in Obsidian, then a build of the lists           | the same as A, and the renderer inside the plugin                                                                                              |
| C     | the site model, the markup of the changed notes, the upload | the same as today but no full build ever: the site model of the live release comes from a private object of the release (tens of MB, estimate) |
| D     | as C, plus an Astro build of the touched generated pages    | as C, plus the Astro cache of the generated pages                                                                                              |

In every option the device still holds the token of the deployment. Only a later step (point 7 or 8 of issue 232: a build service or an always-on machine) removes the deploy setup from the devices. C makes that step small, because the job that remains (site model, markup, upload) is light and has no Astro build.

## 7. Cost on Cloudflare

Facts: the Worker already runs first for every path but the folders of the bundles, the search, the graph, the folder tree and the link previews (`run_worker_first` of `workerConfiguration()`). So every page request is already a billed Worker request today. Requests to static assets are free. This note assumes the Workers Paid plan.

Prices (Workers Paid, current pricing pages): $5 a month; 10 million requests included, then $0.30 per million; 30 million CPU ms included, then $0.02 per million CPU ms. R2 Standard: $0.0185 per GB-month, Class A (writes) $4.50 per million, Class B (reads) $0.36 per million, 10 GB-month, 1 million Class A and 10 million Class B free each month, no egress fee. KV: reads $0.50 per million after 10 million, writes $5.00 per million after 1 million. D1: 25 billion rows read and 50 million rows written included, then $0.001 per million rows read and $1.00 per million rows written; 5 GB included, then $0.75 per GB-month.

The traffic of the site is not in the repository. The table uses an assumed 10 million page requests a month, with every request a cache miss (the worst case).

|              | Extra cost per month (estimate)                                                                                                                                                                                                                                                                                                                                                                                                                                                    | From                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A            | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | the same release model as today                    |
| B            | none on Cloudflare                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |                                                    |
| C            | CPU: 10 million renders at 10 ms are 100 million CPU ms, so about $1.40 above the included amount (if the Worker used none of it before). R2 reads: 2 reads per miss are 20 million, so about $3.60. R2 writes: 100 publications of 2,000 pages are 200,000, inside the free amount; a settings change costs about 50,000 writes ($0.23 when the free amount is used up). Storage: page data and markup about 1 GB (estimate), inside the free 10 GB if the attachments leave room | the prices above; a real hit rate makes it smaller |
| D            | less than C: only the note pages render                                                                                                                                                                                                                                                                                                                                                                                                                                            |                                                    |
| Search in D1 | inside the included amounts for a plausible use (estimate): storage about 0.2 to 0.5 GB; a full index of 20,800 notes writes about 1 to 10 million rows; reads depend on the rows that FTS5 reads per query, which must be measured                                                                                                                                                                                                                                                | D1 prices above                                    |

The cost is not the deciding factor. The risk and the work are.

## 8. Effect on the rules and the budgets

### Performance budgets (R57, PERF-20 to PERF-29)

- A, D (generated pages): the pages stay the same bytes from the same renderer. No change.
- C, D (note pages): the same components give the same HTML, so the bytes, the requests and the CLS budgets hold. What changes is the time to the first byte on a cache miss: one read of R2 and a render (estimate: 20 to 150 ms more, depends on the data center). The Lighthouse budgets of CI run on the plain local server and do not see it: a new budget for the time to the first byte of a miss is needed. A larger Worker (the Astro runtime and the components) can slow the start of an instance: PERF-29 (`bun run first-request`) must be measured again.
- The search in D1 makes the first search much lighter than the 350 KB of PERF-21 (estimate: a few KB per answer).

### SEO

- A: no change.
- C, D: the same HTML, canonical link, original (ADR 0010) and JSON-LD (the breadcrumb data, `Breadcrumb.astro`), because the same components render it. The sitemaps and IndexNow keep their logic (`release.ts` step 6 compares the live sitemaps with the new ones). The new risk is a server error when R2 fails, where a static file does not fail; the server error page (500, no script) stays. After a change of the code, crawlers make every page render one time per data center: a short peak of CPU and of R2 reads.

### Content Security Policy (the page policy, issue 79)

- Fact: after each build, `writePagePolicy()` reads every page, collects the hashes of the inline scripts and styles, and refuses more than 32 distinct ones (`MAX_INLINE_HASHES`). So the inline code comes from the code, not from the notes: the policy changes only when the code changes. The JSON-LD is a data block and has no hash.
- A: keep the policy of the last full build, and check only the touched pages against it. A touched page with an inline text outside the policy stops the release. A change of the code is a full build anyway.
- C, D: the policy is made when the code is built, from the fixture site, which must hold every variant of the page (music, tabs, reader mode). The CI test checks that each page of the fixture site is covered. The style that alphaTab adds (`tabStylesOf`) is read from the library, not from the notes. Nonces are not an option: a cached page cannot carry a new nonce per answer.

### Business rules

| Rule                                           | A                                                                               | C and D                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. URLs keep working                           | the resolver map is still written whole per release                             | the resolver map is in parts by a hash of the key (`partOfKey`, issue 121): a publication writes only the parts of its paths. The URL parity test runs against the host as today                                                                                                                                                                      |
| 4. The guards win                              | a forced removal is a change like another: its pages are touched pages          | same                                                                                                                                                                                                                                                                                                                                                  |
| 5. Links to notes that are not published       | the pages that link to a note whose state changed are touched pages (section 3) | same                                                                                                                                                                                                                                                                                                                                                  |
| 6. Nothing goes live by itself                 | yes                                                                             | the Worker renders only from the page data of the live release, never from a newer source                                                                                                                                                                                                                                                             |
| 10. Performance is a release criterion         | `bun run budgets:pages` on the touched pages                                    | same, plus the budget of the time to the first byte of a miss                                                                                                                                                                                                                                                                                         |
| 16. A takedown removes everything at once      | as today                                                                        | the takedown deletes the objects of the note in R2 at once (R2 is strongly consistent for a delete) and switches a release without it. The cache cannot serve the page again, because no manifest names its key. The revert keeps its rule: it refuses when a takedown or a forced removal lies between the two releases (`revertRelease`, issue 120) |
| 17. Two implementations, one result            | not touched: the build is not the publishing logic                              | not touched, as long as the upload stays in the deploy command of the site, which both faces start (`deploy.ts` and `cli/src/deploy.rs`, shared cases in `fixtures/canonical/deploy.json`)                                                                                                                                                            |
| 18. The raw Markdown shows what the page shows | same release, same step                                                         | the Markdown form and the page data of a note come from the same cleaned note and switch in the same release                                                                                                                                                                                                                                          |
| 21. Only a sealed state goes live              | the deploy checks the seal before the diff, as today                            | same: the diff runs from the content revision of the live release to the sealed revision. The site model of each release names its content revision, so a device never starts from an older model                                                                                                                                                     |
| 23. Click and keep working                     | no change                                                                       | no change                                                                                                                                                                                                                                                                                                                                             |

The page data holds the ad and the price of the store catalog (CAT-02). A change of the catalog is an input like another: the pages whose ad changed are touched pages.

## 9. Parity of the two implementations

Rule 17 and ADR 0009 cover the publishing logic: the plan, the cleaned notes, the cleaned canvases, the manifest and the edits of the guards. The build of the site is TypeScript only and is not under the rule.

- A, C, D: no change to the parity, if the new work stays in the site (`apps/site`, `scripts/deploy.ts`). A change of the deploy contract (for example a line per note for the status per note of issue 224) lands in `deploy.ts` and `cli/src/deploy.rs` in the same commit, as today.
- B: the HTML becomes an output of the tool. The Rust program needs the renderer, or the parity rule gets an exception. Not recommended.

## 10. Search

Pagefind has no incremental mode: the index is made from scratch at each build (issue 232, comment of the corrections; the Node API documents no merge or update of an index).

|                                          | Pagefind with kept records                                                                                                                                  | Search in the Worker on D1 with FTS5                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| How                                      | each note keeps its search record (title, text, type) with its input hash; the index is made from the records with `addCustomRecord`, with no HTML to parse | one row per note, updated per published note; the Worker answers the queries                                           |
| Time per publication (estimate)          | 30 to 70 s (the index is still written whole; the HTML parse goes)                                                                                          | a few seconds                                                                                                          |
| Files of a release                       | about 23,000                                                                                                                                                | none; the title index stays a static file                                                                              |
| Offline in the installed site            | yes                                                                                                                                                         | no full-text search offline; the title index (SRCH-02) stays a static file, so titles and aliases still answer offline |
| First search                             | up to 350 KB (PERF-21)                                                                                                                                      | a few KB per answer (estimate)                                                                                         |
| Issue 218 (a search endpoint for agents) | needs a second index on the server                                                                                                                          | answered by the same query, as Markdown                                                                                |
| Search with no script                    | no                                                                                                                                                          | possible: a plain form and an answer page (`noindex`)                                                                  |
| Ranking                                  | Pagefind, with its stemming                                                                                                                                 | BM25 of FTS5; the Porter stemmer is English only                                                                       |
| Privacy                                  | the query stays in the browser                                                                                                                              | the query reaches the Worker: its logs (observability is on) must not keep it                                          |
| Cost                                     | none                                                                                                                                                        | see section 7; the rows read per query must be measured                                                                |
| Risk                                     | low                                                                                                                                                         | latency far from the region of the database; the rows read by common words                                             |

A third way, Pagefind in shards joined in the browser (`mergeIndex`), makes only the touched shards again. Each shard adds bytes to the first search and the scores of two shards are not on one scale. It is not recommended.

## 11. Risks and what is reused

| Option | Main risks                                                                                                                                                                                                                                                                                                                                                                                                     | Reused                                                                                                                                                                                                                                                                                                                  |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A      | the flag is experimental and can change; it is off with `build.concurrency` above 1; the copy back of about 74,000 files at each build; a page input missing from the page data gives a stale page; the end integrations must all become incremental; the limit of 100,000 files comes near (about 8,600 more notes at 3 files each, estimate)                                                                 | all of `apps/site`; the deploy of `release.ts`; the plugin as it is                                                                                                                                                                                                                                                     |
| B      | parity; the plugin cannot see the site; HTML in the git history of the content store                                                                                                                                                                                                                                                                                                                           | little                                                                                                                                                                                                                                                                                                                  |
| C      | a second way to run the same components (on request): a component must not use what only the build has (`astro:content`, `node:fs`, sharp); the size and the start of the Worker; the time of a miss; the custom Worker entry with the adapter; a takedown and the caches; the rate limit of the REST API of R2 for many writes (issue 60: the S3 API or a write route of the Worker avoid it); many new parts | the components and the layout; `rendering/page.ts` (the page step), `rendering/markup.ts` on the machine; the resolver, `siteHandler`, the map in parts, the R2 adapter (`r2.ts`), the deploy steps of `release.ts` (forced files, attachments, image variants, IndexNow, revert), the deploy lock; the plugin as it is |
| D      | the risks of C for the note pages, of A for the rest, and two ways to make pages                                                                                                                                                                                                                                                                                                                               | as A and C                                                                                                                                                                                                                                                                                                              |

Common to A, C and D: the page data must be complete. Mitigation: a check that builds the full site and compares it byte for byte with the incremental release (on the fixture vault in CI, and on demand on the real content store). It is the test that makes the whole design safe.

## 12. Migration path

Each step ships alone and leaves a working site. Phase A of issue 232 comes before step 1.

| Step | What                                                                                                                                                                                                                                                                                                                                                               | What the author gains                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1    | The site model and the page data leave the Astro pages: a module computes them from the content store, writes the input hash of every page, and keeps the model of each release (in the deploy clone and as a private object of the release). A report lists the touched pages of a deploy. A test on the fixture vault: an incremental result equals a full build | the fan-out of his real publications, measured; nothing is slower                       |
| 2    | The degree of the neighbors leaves the note page HTML (decision 3)                                                                                                                                                                                                                                                                                                 | fewer touched pages for every option                                                    |
| 3    | A: the Astro flag with the input hash as `cacheKey`; the end integrations work on the touched pages; the upload uses a cache of the hashes; the Markdown forms move to R2 to keep room under the file limit                                                                                                                                                        | one note in 1.5 to 3 min (estimate)                                                     |
| 4    | The full-text search moves to D1 (or to Pagefind with kept records, decision 5); issue 218 uses it                                                                                                                                                                                                                                                                 | 116 s less per deploy; a search endpoint for agents                                     |
| 5    | D: the note pages render on request in the Worker, from page data and markup in R2, cached by input hash; one Worker version per release names its manifest                                                                                                                                                                                                        | one note in about 1 min (estimate); about 41,600 files fewer per release                |
| 6    | C: the generated pages render on request too; no Astro build runs for a publication                                                                                                                                                                                                                                                                                | one note in 20 to 45 s (estimate); a change of the code needs no render of 27,391 pages |
| 7    | Optional: the light job of C (site model, markup, upload) runs on an always-on machine of the author (points 7 and 8 of issue 232)                                                                                                                                                                                                                                 | a second device needs only the plugin                                                   |

The status per note of issue 224 does not wait for these steps: with step 1 the deploy knows which pages each note touched, and the switch says when they are all online.

## 13. Recommendation

1. The end state is C: pages made on request at the edge with the same Astro components, from page data in R2, with one Worker version per release. It is the only option that reaches one note in less than a minute with room to spare, and it makes a settings change cheap.
2. Reach it through the steps of section 12: the site model and the input hashes first, then A with the Astro flag, the search in D1, then D, then C. Each step ships alone and gains time.
3. Reject B.

## 14. Decisions for the author

1. The end state: C (pages on request in the Worker), A only, or D. Recommended: C, reached through A and D.
2. Exact releases: an incremental release must equal a full build, checked by a comparison test, or a small difference is accepted until the next full build. Recommended: exact, with the comparison test on the fixture vault in CI and on demand on the real content store.
3. The degree of each neighbor leaves the HTML of the note page and loads with the local graph after the page shows. Recommended: yes (the list of neighbors stays as links in the page).
4. Option B. Recommended: rejected (parity rule, the plugin cannot see the site).
5. The full-text search: D1 with FTS5 (no full-text search offline; titles stay offline), or Pagefind with kept records (stays offline, about 30 to 70 s per deploy). Recommended: D1, after a short prototype that measures the rows read per query and the time of an answer far from its region.
6. The log of the queries of a search in D1: no query kept in the logs of the Worker. Recommended: yes.
7. The store of the page data: R2 (strongly consistent) or KV (60 s or more to show a change). Recommended: R2.
8. The switch of a release in C: one Worker version per release that names its manifest, or a pointer object read by the requests. Recommended: one Worker version (BUILD-07 and the revert stay as they are).
9. The cache of a page: the Cache API with the input hash in its key, no purge. Recommended: yes.
10. Quick win 2 (pages in parallel) and the Astro flag exclude each other. Recommended: parallel pages for a full build, the flag (one process) for an incremental build.
11. The Markdown forms move to R2 at step 3, to keep room under the limit of 100,000 files. Recommended: yes.
12. The site model of each release is kept as a private object, so that any device publishes without a full build first. Recommended: yes.
13. The writes to R2 from the machine: the S3 API (one more secret on the device) or a write route of the Worker (one key, checked by the Worker), against the rate limit of the REST API. Recommended: the S3 API at first; the write route with step 7.

## The One Thing

Build step 1: the site model with an input hash for every page and the test that an incremental result equals a full build, because every fast option depends on it and it already shows the real fan-out of a publication.

## Sources

- Issues 224, 232 and 218 of this repository, with their comments (measures of 2026-12-08).
- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Cloudflare R2 consistency: https://developers.cloudflare.com/r2/reference/consistency/
- Cloudflare KV, how it works: https://developers.cloudflare.com/kv/concepts/how-kv-works/
- Cloudflare D1, SQL statements (FTS5): https://developers.cloudflare.com/d1/sql-api/sql-statements/
- Cloudflare Workers Cache API: https://developers.cloudflare.com/workers/runtime-apis/cache/
- Cloudflare static assets, direct upload: https://developers.cloudflare.com/workers/static-assets/direct-upload/
- Cloudflare cache purge: https://developers.cloudflare.com/cache/how-to/purge-cache/
- Astro, experimental incremental static builds: https://docs.astro.build/en/reference/experimental-flags/incremental-build/
- Astro, Cloudflare adapter: https://docs.astro.build/en/guides/integrations-guide/cloudflare/
- Pagefind, Node API: https://pagefind.app/docs/node-api/
- Pagefind, multisite search: https://pagefind.app/docs/multisite/
