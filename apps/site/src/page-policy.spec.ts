import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
    CLOUDFLARE_BEACON_ORIGIN,
    hashSource,
    inlineCodeOf,
    MAX_INLINE_HASHES,
    pagePolicy
} from './page-policy.ts'

// The Content Security Policy of the pages (SEC-01, issue 79). The browser
// test (`browser-page.spec.ts`) loads the built fixture site under it.

const ANALYTICS = {
    siteId: 'notes.example',
    script: 'https://stats.example/js/script.manual.js',
    event: 'https://stats.example/api/event'
}

describe('the inline code of a page', () => {
    test('is its inline scripts and styles, not its script files', () => {
        const code = inlineCodeOf(
            '<head><script>a()</script><script type="module" src="/_astro/x.js"></script><style>p{}</style></head><body><script>\nb()\n</script></body>'
        )
        expect([...code.scripts]).toEqual(['a()', '\nb()\n'])
        expect([...code.styles]).toEqual(['p{}'])
    })

    test('refuses a style attribute, which no hash allows', () => {
        expect(() => inlineCodeOf('<p style="color:red">x</p>', 'x.html')).toThrow(
            'x.html has a style attribute'
        )
        expect([...inlineCodeOf('<p>style="x"</p>').scripts]).toEqual([])
    })

    // A text of a note that names the attribute is no attribute.
    test.each([
        '<meta name="description" content="Why the style= attribute is bad">',
        '<title>style="x"</title>',
        '<img alt="a style=&quot;x&quot; b" src="/a.png">',
        '<a aria-label="style=bold" href="/x">x</a>',
        '<pre><code>&lt;p style="x"&gt;</code></pre>'
    ])('accepts a page whose text names the style attribute: %s', (html) => {
        expect(() => inlineCodeOf(html)).not.toThrow()
    })

    test('hashes only the scripts that run, not a data block', () => {
        const code = inlineCodeOf(
            '<script type="application/ld+json">{"a":1}</script><script type="module">m()</script><script type="text/javascript">j()</script><script type="importmap">{}</script>'
        )
        expect([...code.scripts]).toEqual(['m()', 'j()'])
    })
})

describe('the policy of the pages', () => {
    test('allows the hash of each inline text, as the browser computes it', () => {
        const hash = createHash('sha256').update('a()', 'utf8').digest('base64')
        expect(hashSource('a()')).toBe(`'sha256-${hash}'`)
        const policy = pagePolicy({ scripts: new Set(['a()']), styles: new Set(['p{}']) })
        expect(policy).toContain(`script-src 'self' 'sha256-${hash}'`)
        expect(policy).toContain(`style-src 'self' ${hashSource('p{}')}`)
    })

    test('is strict, and allows the analytics proxy only with the settings of the target', () => {
        const none = pagePolicy({ scripts: new Set(), styles: new Set() })
        expect(none).toBe(
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://www.dsebastien.net; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        )
        const withAnalytics = pagePolicy({ scripts: new Set(), styles: new Set() }, ANALYTICS)
        expect(withAnalytics).toContain(
            "script-src 'self' https://stats.example https://static.cloudflareinsights.com;"
        )
        expect(withAnalytics).toContain("connect-src 'self' https://stats.example ")
    })

    // Cloudflare injects its Web Analytics beacon into the pages of the
    // production host, the one target with analytics settings (issue 254,
    // R156). The beacon is a script of `static.cloudflareinsights.com`, and an
    // injected beacon sends its reports to `/cdn-cgi/rum` of the page's own
    // host, which `connect-src 'self'` covers: no other origin is added.
    test('allows the beacon of Cloudflare Web Analytics on the production host only', () => {
        const production = pagePolicy({ scripts: new Set(), styles: new Set() }, ANALYTICS)
        const directive = (policy: string, name: string): string[] =>
            (policy.split('; ').find((part) => part.startsWith(`${name} `)) ?? '')
                .split(' ')
                .slice(1)
        expect(directive(production, 'script-src')).toContain(CLOUDFLARE_BEACON_ORIGIN)
        expect(directive(production, 'connect-src')).toContain("'self'")
        expect(directive(production, 'connect-src')).not.toContain(CLOUDFLARE_BEACON_ORIGIN)
        expect(production.match(/cloudflareinsights/gu)).toHaveLength(1)
        // A preview host, a local build and the tests have no analytics settings.
        expect(pagePolicy({ scripts: new Set(), styles: new Set() })).not.toContain(
            'cloudflareinsights'
        )
    })

    test('stops a build whose inline scripts change with the page', () => {
        const scripts = new Set(
            Array.from({ length: MAX_INLINE_HASHES + 1 }, (_, i) => `v(${String(i)})`)
        )
        expect(() => pagePolicy({ scripts, styles: new Set() })).toThrow('distinct inline scripts')
    })
})
