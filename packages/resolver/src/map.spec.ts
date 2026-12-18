import { describe, expect, test } from 'bun:test'
import { resolverMapFrom } from './map.ts'
import { applyRedirectList } from './redirects.ts'
import { resolverMapOf, type SiteFiles } from './site.ts'

const FILES: SiteFiles = {
    home: 'index.html',
    notFound: '404.html',
    gone: '410.html',
    robots: 'robots.txt',
    icon: 'favicon.ico',
    page: (path) => `page/${path}.html`,
    markdown: (path) => `-/md/${path}`,
    folder: (path) => `folder/${path}.html`,
    choice: (paths) => `choice/${paths.join('+')}.html`
}

const KEY = 'ab'.repeat(32)

/** A map with every part, as a release holds it: JSON text. */
function written(): Record<string, unknown> {
    const base = resolverMapOf(
        [
            { path: 'Welcome.md', aliases: ['Hello'] },
            { path: '10 Garden/Mint.md', aliases: [], formerPaths: ['10 Garden/Herbs/Mint.md'] }
        ],
        { ...FILES, homeMarkdown: '-/home.md' },
        { [`/-/attachments/${KEY}/photo.png`]: KEY },
        {},
        [{ path: '10 Garden/Rain barrel.md', aliases: [] }]
    )
    const { map } = applyRedirectList(base, {
        redirects: [{ from: 'Old/Mint', to: '/10+Garden/Mint' }],
        gone: ['Old/Stats'],
        prefixes: [{ from: 'Old docs/', to: '/Welcome' }]
    })
    // The cast is the boundary of the test: the text of a map is a record.
    return JSON.parse(JSON.stringify(map)) as Record<string, unknown>
}

describe('the reader of a resolver map', () => {
    test('takes a map that the build wrote, as it is', () => {
        const value = written()
        expect(resolverMapFrom(value)).toBe(value as never)
    })

    // Issue 109: the service worker and the web app manifest of the PWA.
    test('takes the files of the PWA', () => {
        const value = {
            pages: {},
            files: {
                '/-/sw.js': { file: '-/sw.js', type: 'worker' },
                '/-/manifest.webmanifest': { file: '-/manifest.webmanifest', type: 'manifest' }
            }
        }
        expect(resolverMapFrom(value)).toEqual(value as never)
        expect(() =>
            resolverMapFrom({ pages: {}, files: { '/-/x.js': { file: 'x.js', type: 'script' } } })
        ).toThrow()
    })

    // R179: the class of a third-party note, which an older reader ignores.
    test('takes the class of a third-party note, on its page and on its Markdown entry only', () => {
        const value = {
            pages: { '/Ode': './page/Ode.html' },
            files: {
                '/-/md/Ode.md': {
                    file: '-/md/Ode.md',
                    type: 'markdown',
                    contentClass: 'third-party'
                }
            }
        }
        expect(resolverMapFrom(value)).toEqual(value as never)
        expect(() =>
            resolverMapFrom({
                pages: {},
                files: { '/-/md/Ode.md': { file: 'x.md', type: 'markdown', contentClass: 'own' } }
            })
        ).toThrow()
    })

    // R182: the class of a note that is all rights reserved.
    test('takes the class of an all-rights-reserved note, and no other name of a class', () => {
        const value = {
            pages: { '/Manual': '././page/Manual.html' },
            files: {
                '/-/md/Manual.md': {
                    file: '-/md/Manual.md',
                    type: 'markdown',
                    contentClass: 'all-rights-reserved'
                }
            }
        }
        expect(resolverMapFrom(value)).toEqual(value as never)
        expect(() =>
            resolverMapFrom({
                pages: {},
                files: {
                    '/-/md/Manual.md': { file: 'x.md', type: 'markdown', contentClass: 'reserved' }
                }
            })
        ).toThrow()
    })

    // The reader of main before the marks (59e90bee), copied: it must take an entry with the extra key.
    test('is taken by the reader of before the marks, which ignores the key contentClass', () => {
        const oldIsSiteFile = (value: unknown): boolean =>
            typeof value === 'object' &&
            value !== null &&
            typeof (value as Record<string, unknown>)['file'] === 'string' &&
            ['markdown', 'text', 'icon', 'xml', 'worker', 'manifest', 'canvas'].includes(
                String((value as Record<string, unknown>)['type'])
            )
        expect(
            oldIsSiteFile({ file: '-/md/Ode.md', type: 'markdown', contentClass: 'third-party' })
        ).toBe(true)
    })

    test('takes a map with its pages only', () => {
        expect(resolverMapFrom({ pages: {} })).toEqual({ pages: {} })
    })

    test.each([
        ['a text', 'pages'],
        ['a list', []],
        ['nothing', null],
        ['a map without pages', {}],
        ['a page that is not a file name', { pages: { '/Welcome': 1 } }]
    ])('refuses %s', (_name, value) => {
        expect(() => resolverMapFrom(value)).toThrow('-/resolver-map.json is not a resolver map')
    })

    test.each([
        ['files', { '/robots.txt': { file: 'robots.txt', type: 'html' } }],
        ['files', { '/favicon.ico': { file: 'favicon.ico', type: 'image' } }],
        ['attachments', { '/-/attachments/x/photo.png': '../outside' }],
        ['folded', { welcome: ['/Welcome'] }],
        ['names', { welcome: '/Welcome' }],
        ['aliases', { hello: [1] }],
        ['choices', { '/Welcome': {} }],
        ['notFound', 404],
        ['gone', { longest: -1, paths: {}, folded: {}, names: {}, aliases: {} }],
        ['gone', { longest: 3, paths: { a: 'yes' }, folded: {}, names: {}, aliases: {} }],
        ['forms', { '/': 1 }],
        ['folderLists', { '/Garden': 'yes' }],
        ['former', { folded: {}, names: {} }],
        ['former', { folded: { a: '/A' }, names: {}, markdown: {} }],
        ['redirects', { longest: 1, folded: {} }],
        [
            'redirects',
            {
                longest: 1,
                folded: {},
                prefixes: {},
                prefixLengths: [],
                temporary: { a: 1 },
                counts: {}
            }
        ],
        [
            'redirects',
            {
                longest: 1,
                folded: {},
                prefixes: {},
                prefixLengths: [],
                temporary: {},
                counts: { a: 'x' }
            }
        ],
        ['redirects', { longest: 1, folded: {}, prefixes: {}, prefixLengths: [] }],
        ['redirects', { longest: 1, folded: {}, prefixes: {}, prefixLengths: ['3'] }],
        ['redirects', { longest: 1, folded: {}, prefixes: {} }],
        ['redirects', { folded: {}, prefixes: {} }],
        ['redirects', { longest: -1, folded: {}, prefixes: {} }],
        ['redirects', { longest: 1, folded: { a: ['/A'] }, prefixes: {} }],
        ['redirects', { longest: 1, folded: {}, prefixes: [['a/', '/A']] }]
    ])('refuses a map with a wrong part "%s"', (part, value) => {
        expect(() => resolverMapFrom({ ...written(), [part]: value })).toThrow(
            'is not a resolver map'
        )
    })
})
