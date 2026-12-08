import { describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { ctaScript } from './ads/cta.ts'
import { modeSwitchScript } from './mode.ts'
import {
    PAGE_PARTS,
    PAGE_SCRIPT_PATH,
    PART_SCRIPTS,
    pageScript,
    partsAttribute
} from './page-script.ts'

// The shared script of the pages (issue 232, R141): one file, whose parts
// run only on a page that names them, in the order of the inline scripts
// that they replace.

/** A page for the shared script: its `data-parts`, and what the parts did. */
function run(parts: string | undefined): {
    listeners: string[]
    window: Record<string, unknown>
    queried: string[]
} {
    const listeners: string[] = []
    const queried: string[] = []
    const window: Record<string, unknown> = {}
    const document = {
        currentScript: parts === undefined ? null : { dataset: { parts } },
        visibilityState: 'visible',
        querySelector: (selector: string) => {
            queried.push(selector)
            return null
        },
        querySelectorAll: (selector: string) => {
            queried.push(selector)
            return []
        },
        addEventListener: (name: string) => listeners.push(`document ${name}`)
    }
    runInNewContext(pageScript, {
        window,
        document,
        addEventListener: (name: string) => listeners.push(name)
    })
    return { listeners, window, queried }
}

describe('the shared script of the pages', () => {
    test('holds every part once, in the order of the parts', () => {
        const places = PAGE_PARTS.map((part) => pageScript.indexOf(PART_SCRIPTS[part]))
        expect(places.every((place) => place > 0)).toBe(true)
        expect([...places].sort((a, b) => a - b)).toEqual(places)
        expect(pageScript.indexOf(ctaScript)).toBe(pageScript.lastIndexOf(ctaScript))
        expect(pageScript.indexOf(modeSwitchScript)).toBe(pageScript.lastIndexOf(modeSwitchScript))
    })

    test('is a file of the build, named with a hash of its text', () => {
        expect(PAGE_SCRIPT_PATH).toMatch(/^\/_astro\/page\.[\w-]{8}\.js$/u)
    })

    test('runs no part on a page that names none, or with no script element', () => {
        for (const parts of [undefined, '']) {
            const page = run(parts)
            expect(page.listeners).toEqual([])
            expect(page.queried).toEqual([])
            expect(page.window).toEqual({})
        }
    })

    test('runs only the parts that the page names', () => {
        const page = run('cta')
        // The ad clicks: the queue of the analytics and one listener in the capture phase.
        expect(typeof page.window['plausible']).toBe('function')
        expect(page.listeners).toEqual(['click'])
        expect(page.queried).toEqual([])
    })

    // Business rule 9: the page view is in the queue before the analytics script reads it.
    test('queues the page view first, and the ad clicks use the same queue', () => {
        const page = run('page-view cta')
        const plausible = page.window['plausible'] as { q?: unknown[][] } | undefined
        expect(plausible?.q?.map((call) => [...call])).toEqual([['pageview']])
        expect(page.listeners).toEqual(['pageshow', 'click'])
    })

    test('names the parts of a page in their order, each once', () => {
        expect(partsAttribute(['mode-switch', 'reader', 'page-view', 'reader'])).toBe(
            'page-view reader mode-switch'
        )
        expect(partsAttribute([])).toBe('')
    })
})
