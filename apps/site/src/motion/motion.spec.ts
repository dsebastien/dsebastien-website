import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { freshRows, MOTION_SHEET, revealRadius, startMotion, TITLE_NAME } from './motion.ts'

// The script of the motion (issue 153, R127): the late style sheet, the title
// that moves to its note page, the reveal of a change of the mode or the
// theme, the rows that a new answer adds and the images that load late. A DOM
// test in happy-dom, with fakes for what it lacks (the view transitions).

const SHEET = '/_astro/motion.test.css'

/** The window of a page, as the script of the motion takes it. */
type PageWindow = globalThis.Window & typeof globalThis

let window: Window | undefined

afterEach(async () => {
    await window?.happyDOM.close()
    window = undefined
})

/** A page in happy-dom, with a reader who accepts motion or not. */
function page(
    body: string,
    reduced = false
): { window: Window; document: Document; win: PageWindow } {
    window = new Window({
        url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel',
        width: 1024,
        height: 768,
        settings: { device: { prefersReducedMotion: reduced ? 'reduce' : 'no-preference' } }
    })
    const document = window.document as unknown as Document
    document.body.innerHTML = body
    return { window, document, win: window as unknown as PageWindow }
}

/** A frame of the page, then a task. */
const frame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))

const sheets = (document: Document): string[] =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map(
        (link) => link.getAttribute('href') ?? ''
    )

describe('the late style sheet', () => {
    test('is linked once, after the first picture, by the script', async () => {
        const { document, win } = page('<main><p>Text</p></main>')
        startMotion(win, SHEET)
        startMotion(win, SHEET)
        expect(sheets(document)).toEqual([])
        await frame()
        expect(sheets(document)).toEqual([SHEET])
        const link = document.querySelector(`link[${MOTION_SHEET}]`)
        expect(link?.parentElement?.tagName).toBe('HEAD')
        // Not a part of the first picture: no link of the page blocks it.
        expect(link?.getAttribute('blocking')).toBeNull()
        expect(link?.getAttribute('media')).toBeNull()
    })

    test('is not loaded, and nothing is watched, for a reader who asks for less motion', async () => {
        const { document, win } = page('<main><ol data-search-list></ol></main>', true)
        startMotion(win, SHEET)
        const list = document.querySelector('ol') as HTMLOListElement
        list.append(document.createElement('li'))
        await frame()
        expect(sheets(document)).toEqual([])
        expect(list.querySelector('.motion-in')).toBeNull()
    })
})

describe('the rows that a new answer adds', () => {
    test('are the rows whose keys the list did not show, in their order', () => {
        expect(freshRows(undefined, ['a', 'b'])).toEqual([])
        expect(freshRows(new Set(['a']), ['a', 'b', 'c'])).toEqual([1, 2])
        expect(freshRows(new Set(['a', 'b']), ['b', 'a'])).toEqual([])
        expect(freshRows(new Set(), ['a'])).toEqual([0])
    })

    test('rise in on the search page; the rows that stay do not move', async () => {
        const { document, win } = page(
            '<main><ol data-search-list></ol><ol data-search-list></ol></main>'
        )
        startMotion(win, SHEET)
        const list = document.querySelector('ol') as HTMLOListElement
        const row = (path: string): HTMLLIElement => {
            const item = document.createElement('li')
            item.className = 'search-result'
            const link = document.createElement('a')
            link.href = path
            item.append(link)
            return item
        }
        list.replaceChildren(row('/a'), row('/b'))
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 0))
        // An empty list seen at the start: its first answers rise in.
        expect([...list.children].map((item) => item.classList.contains('motion-in'))).toEqual([
            true,
            true
        ])
        list.replaceChildren(row('/b'), row('/c'), row('/d'))
        await new Promise((resolve) => setTimeout(resolve, 0))
        const items = [...list.children] as HTMLElement[]
        expect(items.map((item) => item.classList.contains('motion-in'))).toEqual([
            false,
            true,
            true
        ])
        expect(items.map((item) => item.style.getPropertyValue('--motion-index'))).toEqual([
            '',
            '0',
            '1'
        ])
    })

    test('of the palette rise in once it shows; its first list does not move, its panel does', async () => {
        const { document, win } = page('<main></main>')
        startMotion(win, SHEET)
        const dialog = document.createElement('dialog')
        dialog.className = 'palette'
        const list = document.createElement('div')
        list.className = 'palette-list'
        const option = (title: string): HTMLElement => {
            const row = document.createElement('div')
            row.className = 'palette-option'
            row.textContent = title
            return row
        }
        list.append(option('Open the graph'))
        dialog.append(list)
        document.body.append(dialog)
        await new Promise((resolve) => setTimeout(resolve, 0))
        list.replaceChildren(option('Open the graph'), option('Rain barrel'))
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect([...list.children].map((item) => item.classList.contains('motion-in'))).toEqual([
            false,
            true
        ])
    })
})

describe('the images that load late', () => {
    /** An image of the note, loaded or not, at a place of the page. */
    function image(document: Document, id: string, complete: boolean, top: number): void {
        const element = document.getElementById(id) as HTMLImageElement
        Object.defineProperty(element, 'complete', { value: complete })
        element.getBoundingClientRect = () =>
            ({ top, bottom: top + 100, left: 0, right: 100, width: 100, height: 100 }) as DOMRect
    }

    test('fade in only out of view and lazy: never the first image, never one in view', () => {
        const { document, win } = page(
            `<main>
                <img id="first" src="/a.png" fetchpriority="high" alt="">
                <img id="near" src="/b.png" loading="lazy" alt="">
                <img id="far" src="/c.png" loading="lazy" alt="">
                <img id="done" src="/d.png" loading="lazy" alt="">
            </main>`
        )
        image(document, 'first', false, 0)
        image(document, 'near', false, 300)
        image(document, 'far', false, 3000)
        image(document, 'done', true, 4000)
        startMotion(win, SHEET)
        const faded = [...document.querySelectorAll('img.motion-image')].map((each) => each.id)
        expect(faded).toEqual(['far'])
        const far = document.getElementById('far') as HTMLImageElement
        far.dispatchEvent(new win.Event('load'))
        expect(far.classList.contains('motion-shown')).toBe(true)
    })
})

describe('the title that moves to its note page', () => {
    /** The event `pageswap` of a move to an address, with a view transition. */
    function swap(win: PageWindow, to: string | undefined): void {
        const event = new win.Event('pageswap')
        Object.assign(event, {
            viewTransition: { skipTransition: () => undefined },
            activation: to === undefined ? null : { entry: { url: to } }
        })
        win.dispatchEvent(event)
    }

    const LIST = `<main>
        <h1 data-note-title>Garden</h1>
        <a id="card" class="card-link" href="/10+Garden/Compost"><span>Compost</span><span>Note</span></a>
        <a id="plain" href="/10+Garden/Seeds">Seeds</a>
    </main>`

    test('names the title of the card that leads to it, and no other title', () => {
        const { document, win } = page(LIST)
        startMotion(win, SHEET)
        const card = document.getElementById('card') as HTMLAnchorElement
        card.addEventListener('click', (event) => {
            event.preventDefault()
        })
        card.click()
        swap(win, card.href)
        const title = card.firstElementChild as HTMLElement
        expect(title.style.viewTransitionName).toBe(TITLE_NAME)
        // A title on two lines is two boxes: one box, so the browser takes its picture.
        expect(title.style.display).toBe('inline-block')
        const heading = document.querySelector<HTMLElement>('h1[data-note-title]')
        expect(heading?.style.viewTransitionName).toBe('none')
    })

    test('names nothing for a move that no link of the page started', () => {
        const { document, win } = page(LIST)
        startMotion(win, SHEET)
        swap(win, 'https://notes.dsebastien.net/10+Garden/Compost')
        expect(document.querySelector<HTMLElement>('#card span')?.style.viewTransitionName).toBe('')
        expect(
            document.querySelector<HTMLElement>('h1[data-note-title]')?.style.viewTransitionName
        ).toBe('none')
    })

    test('a page that the back and forward cache gives back loses the names', () => {
        const { document, win } = page(LIST)
        startMotion(win, SHEET)
        const card = document.getElementById('card') as HTMLAnchorElement
        card.addEventListener('click', (event) => {
            event.preventDefault()
        })
        card.click()
        swap(win, card.href)
        const shown = new win.Event('pageshow')
        Object.assign(shown, { persisted: true })
        win.dispatchEvent(shown)
        const title = card.firstElementChild as HTMLElement
        expect(title.style.viewTransitionName).toBe('')
        expect(title.style.display).toBe('')
        expect(
            document.querySelector<HTMLElement>('h1[data-note-title]')?.style.viewTransitionName
        ).toBe('')
    })
})

describe('the reveal of a change of the mode or the theme', () => {
    test('reaches the farthest corner of the screen from the control', () => {
        expect(revealRadius(0, 0, 300, 400)).toBe(500)
        expect(revealRadius(150, 200, 300, 400)).toBe(250)
        expect(revealRadius(300, 0, 300, 400)).toBe(500)
    })

    /** A page with the Appearance button and the two modes of its panel, which counts the changes. */
    function modePage(hidden = false): {
        document: Document
        win: PageWindow
        light: HTMLInputElement
        changes: () => number
    } {
        const { document, win } = page(
            `<header>
                <button type="button" data-appearance-button>A</button>
                <div ${hidden ? 'hidden' : ''} data-appearance-panel>
                    <label><input type="radio" name="mode" value="dark" data-mode-choice checked>Dark</label>
                    <label><input type="radio" name="mode" value="light" data-mode-choice>Light</label>
                </div>
            </header>`
        )
        document.documentElement.dataset['theme'] = 'dark'
        const light = document.querySelector('[value="light"]') as HTMLInputElement
        let changes = 0
        light.addEventListener('change', () => {
            changes += 1
        })
        return { document, win, light, changes: () => changes }
    }

    test('runs the change of the mode once, inside a view transition', async () => {
        const { document, win, light, changes } = modePage()
        let inTransition = false
        light.addEventListener('change', () => {
            expect(inTransition).toBe(true)
        })
        const finished = Promise.resolve()
        Object.assign(document, {
            startViewTransition: (update: () => void) => {
                inTransition = true
                expect(document.documentElement.hasAttribute('data-motion-reveal')).toBe(true)
                update()
                inTransition = false
                return {
                    ready: Promise.reject(new Error('skipped')),
                    updateCallbackDone: Promise.resolve(),
                    finished
                }
            }
        })
        startMotion(win, SHEET)
        light.click()
        await finished
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(changes()).toBe(1)
        expect(light.checked).toBe(true)
        expect(document.documentElement.hasAttribute('data-motion-reveal')).toBe(false)
    })

    // The palette clicks a choice of the closed panel: the circle grows from the button of the
    // panel, not from the corner of the screen.
    test('grows from the Appearance button when its panel is closed', async () => {
        const { document, win, light } = modePage(true)
        const button = document.querySelector('button') as HTMLButtonElement
        const box = { left: 200, top: 10, width: 40, height: 40 }
        button.getBoundingClientRect = () => box as DOMRect
        const frames: unknown[] = []
        document.documentElement.animate = ((keyframes: unknown) => {
            frames.push(keyframes)
            return { finished: Promise.resolve() }
        }) as unknown as HTMLElement['animate']
        Object.assign(document, {
            startViewTransition: (update: () => void) => {
                update()
                return {
                    ready: Promise.resolve(),
                    updateCallbackDone: Promise.resolve(),
                    finished: Promise.resolve()
                }
            }
        })
        startMotion(win, SHEET)
        light.click()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(JSON.stringify(frames)).toContain('at 220px 30px')
    })

    test('changes the mode at once in a browser with no view transitions', () => {
        const { win, light, changes } = modePage()
        startMotion(win, SHEET)
        light.click()
        expect(changes()).toBe(1)
    })

    test('reads the setting at each change: a reader who asks for less motion later gets none', () => {
        const { document, win, light, changes } = modePage()
        let transitions = 0
        Object.assign(document, {
            startViewTransition: () => {
                transitions += 1
                throw new Error('not expected')
            }
        })
        startMotion(win, SHEET)
        ;(window as Window).happyDOM.settings.device.prefersReducedMotion = 'reduce'
        light.click()
        expect(transitions).toBe(0)
        expect(changes()).toBe(1)
    })

    test('makes the change when the browser refuses the transition', () => {
        const { document, win, light, changes } = modePage()
        Object.assign(document, {
            startViewTransition: () => {
                throw new Error('a transition runs already')
            }
        })
        startMotion(win, SHEET)
        light.click()
        expect(changes()).toBe(1)
        expect(document.documentElement.hasAttribute('data-motion-reveal')).toBe(false)
    })

    test('leaves no promise unhandled when the change fails in the transition', async () => {
        const { document, win, light } = modePage()
        light.addEventListener('change', () => {
            throw new Error('the change fails')
        })
        const unhandled: unknown[] = []
        const note: NodeJS.UnhandledRejectionListener = (reason) => {
            unhandled.push(reason)
        }
        process.on('unhandledRejection', note)
        try {
            Object.assign(document, {
                startViewTransition: (update: () => void) => {
                    // The callback of a browser fails: its promises reject.
                    try {
                        update()
                    } catch {
                        // The browser keeps the failure in the promises below.
                    }
                    const done = Promise.reject(new Error('the change fails'))
                    return { ready: done, updateCallbackDone: done, finished: done }
                }
            })
            startMotion(win, SHEET)
            light.click()
            await new Promise((resolve) => setTimeout(resolve, 20))
            expect(unhandled).toEqual([])
            expect(document.documentElement.hasAttribute('data-motion-reveal')).toBe(false)
        } finally {
            ;(process as NodeJS.EventEmitter).removeListener('unhandledRejection', note)
        }
    })
})
