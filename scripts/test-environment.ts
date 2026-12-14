import { fileURLToPath } from 'node:url'

// The preload of every test run (`bunfig.toml`). A build of the site that a
// test starts inherits this environment: its checks run in the strict mode,
// where a warning of NAV-07 or of a link to no page stops the build too
// (`apps/site/src/site-checks.ts`, decision R65). A build of real notes warns.
// The name is SITE_CHECKS_MODE of site-checks.ts, which this preload does not
// import: a test there checks that both say the same.
process.env['SITE_CHECKS'] = 'strict'

// A build that a test starts has no analytics (AN-01), also when the shell
// names settings: a test that needs them gives its own invented ones. The name
// is ANALYTICS_VARIABLE of apps/site/src/analytics/analytics.ts.
process.env['SITE_ANALYTICS'] = ''

// Every device of a test has the seal key of the tests (R104), built at run
// time: `testSealKey()` of packages/testing, the same as the Rust tests. A
// test of a missing key gives its device another source. The name is
// SEAL_KEY_VARIABLE of apps/plugin/src/publishing/seal.ts.
process.env['VAULT_PUBLISH_SEAL_KEY'] = '5e'.repeat(32)

// A build that a test starts reads no preview of a link card and fetches
// none (CARD-06): a test that needs them gives its own cache. The name is
// LINK_PREVIEWS of apps/site/src/link-previews/build-previews.ts.
process.env['LINK_PREVIEWS'] = ''

// The test files run in several processes at the same time (`scripts/test.ts`):
// the builds of the site that the tests of one process start get a cache
// folder of that process, next to the default one of Astro
// (`apps/site/node_modules/.astro-<process id>`, where the packages of the
// site resolve), so that two builds never share the data store or the
// dependencies of Vite. The runner
// removes the folder after the run. A value that is already set stays. The
// name is TEST_CACHE_VARIABLE of `apps/site/src/build-environment.ts`, which this
// preload does not import: a test there checks that both say the same.
process.env['SITE_CACHE_FOLDER'] ??= fileURLToPath(
    new URL(`../apps/site/node_modules/.astro-${String(process.pid)}`, import.meta.url)
)
