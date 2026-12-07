import { describe, expect, test } from 'bun:test'
import { breadcrumbData, noteTrail, pageTrail } from './breadcrumb.ts'

// The breadcrumb of every page (NAV-08, decision R16, issue 204).

const ORIGIN = 'https://notes.example.org'

describe('the trail of a note', () => {
    test('is Home, the type hub, then the note', () => {
        expect(
            noteTrail(
                { name: 'Frost dates explained', path: '/10+Garden/Frost+dates+explained' },
                { name: 'Permanent notes', path: '/-/types/permanent-notes' }
            )
        ).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Permanent notes', path: '/-/types/permanent-notes' },
            { name: 'Frost dates explained', path: '/10+Garden/Frost+dates+explained' }
        ])
    })

    test('is Home, then the note, for a note with no type', () => {
        expect(noteTrail({ name: 'Welcome', path: '/Welcome' })).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Welcome', path: '/Welcome' }
        ])
    })
})

describe('the trail of a generated page', () => {
    test('is Home, then the page', () => {
        expect(pageTrail({ name: 'Search', path: '/-/search' })).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Search', path: '/-/search' }
        ])
    })

    test('keeps a page with no address of its own without a path', () => {
        expect(pageTrail({ name: 'Not found' })).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Not found' }
        ])
    })
})

describe('the BreadcrumbList data', () => {
    test('has the items of the trail with their absolute links, the last one too', () => {
        const trail = noteTrail(
            { name: 'Seeds of Time', path: '/20+Library/Seeds+of+Time' },
            { name: 'Books', path: '/-/types/books' }
        )

        expect(JSON.parse(breadcrumbData(trail, ORIGIN) ?? '')).toEqual({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            'itemListElement': [
                { '@type': 'ListItem', 'position': 1, 'name': 'Home', 'item': `${ORIGIN}/` },
                {
                    '@type': 'ListItem',
                    'position': 2,
                    'name': 'Books',
                    'item': `${ORIGIN}/-/types/books`
                },
                {
                    '@type': 'ListItem',
                    'position': 3,
                    'name': 'Seeds of Time',
                    'item': `${ORIGIN}/20+Library/Seeds+of+Time`
                }
            ]
        })
    })

    test('cannot close its script element: a "<" of a title is escaped', () => {
        const data = breadcrumbData(
            pageTrail({ name: 'A </script><b>bold</b> title', path: '/A' }),
            ORIGIN
        )

        expect(data).not.toContain('<')
        const parsed = JSON.parse(data ?? '') as { itemListElement: { name: string }[] }
        expect(parsed.itemListElement[1]?.name).toBe('A </script><b>bold</b> title')
    })

    test('is not written for a page with no address of its own', () => {
        expect(breadcrumbData(pageTrail({ name: 'Not found' }), ORIGIN)).toBeUndefined()
    })
})
