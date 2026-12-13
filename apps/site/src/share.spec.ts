import { describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { shareScript, shareTargets } from './share.ts'

// The share button of a note page (issue 187): the share addresses of each
// network, and the part `share` of the shared script, which opens the share
// sheet of the system when it exists. The menus, the copy and the focus are
// tested in the browser (`browser-note-page.spec.ts`).

describe('the share addresses', () => {
    test('lead to the share address of each network, in the order of the main site', () => {
        const url = 'https://notes.example/30+Ideas/Seed+%26+soil'
        const title = 'Seed & soil: a “first” try'
        const page = encodeURIComponent(url)
        const text = encodeURIComponent(title)

        expect(shareTargets(url, title)).toEqual([
            { name: 'X', href: `https://x.com/intent/tweet?text=${text}&url=${page}` },
            {
                name: 'LinkedIn',
                href: `https://www.linkedin.com/shareArticle?mini=true&url=${page}&title=${text}`
            },
            { name: 'Bluesky', href: `https://bsky.app/intent/compose?text=${text}%20${page}` },
            { name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${page}` }
        ])
        // The address and the title stay whole: no `&` or `#` of theirs splits the query.
        const x = new URL(shareTargets(url, title)[0]?.href ?? '')
        expect(x.searchParams.get('url')).toBe(url)
        expect(x.searchParams.get('text')).toBe(title)
    })
})

interface Click {
    prevented: boolean
    preventDefault: () => void
}

/** A page with the Share button, with or without a share sheet. */
function run(share: ((data: unknown) => Promise<void>) | undefined): {
    click: (() => void) | undefined
    event: Click
} {
    const event: Click = {
        prevented: false,
        preventDefault() {
            event.prevented = true
        }
    }
    const state: { listener?: (event: Click) => void } = {}
    const button = {
        dataset: { title: 'Seed and soil', url: 'https://notes.example/Seed' },
        addEventListener: (_name: string, listener: (event: Click) => void) => {
            state.listener = listener
        }
    }
    runInNewContext(shareScript, {
        navigator: share === undefined ? {} : { share },

        addEventListener: () => {},
        document: {
            documentElement: { clientWidth: 1280 },
            querySelector: (selector: string) => (selector === '[data-share]' ? button : null),
            querySelectorAll: () => []
        }
    })
    return {
        click: state.listener === undefined ? undefined : () => state.listener?.(event),
        event
    }
}

describe('the share button with the share sheet of the system', () => {
    test('opens no sheet and keeps its menu with no share sheet', () => {
        const page = run(undefined)

        expect(page.click).toBeUndefined()
    })

    test('opens the sheet with the title and the address, not the menu, and a dismissed sheet is no error', async () => {
        const shared: unknown[] = []
        const page = run((data) => {
            shared.push(data)
            return Promise.reject(new Error('dismissed'))
        })

        page.click?.()
        await Promise.resolve()
        expect(page.event.prevented).toBe(true)
        expect(shared).toEqual([{ title: 'Seed and soil', url: 'https://notes.example/Seed' }])
    })
})
