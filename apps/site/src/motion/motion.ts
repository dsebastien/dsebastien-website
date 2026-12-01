// The motion of the site (issue 153, R127), for a reader who accepts motion:
// the script that the loader of every page imports after `load`
// (`motion-bundle.ts`, through `startPwa()` of `pwa/start.ts`), so that no
// byte of it loads with the page (R57). It links the late style sheet
// (`styles/motion.css`) and runs the parts of the motion that need a script:
// - the title of a card that moves to the title of its note page (the old
//   page names the two parts in `pageswap`; the style sheet of every page
//   names the title of a note page and opts in to the moves between pages);
// - the reveal of a change of the mode or the theme: a circle that grows from
//   the control, in a view transition of the page;
// - the rows that a new answer adds to the palette and to the search page,
//   which rise in (the rows that stay do not move);
// - the images that load late, out of view, which fade in: never the first
//   image of a note, which loads at once (R58), and never an image in view
//   when the script runs, so the largest paint never waits;
// - a listener of a touch, with which iOS Safari applies `:active` (the press
//   of a control).
// A reader who asks for less motion gets none of it: the script stops before
// the style sheet. Nothing here listens to a hover (R95).

/** The attribute of the link of the late style sheet. */
export const MOTION_SHEET = 'data-motion'

/** The name of the title that moves to its note page (the style sheet of every page names its H1). */
export const TITLE_NAME = 'title'

/** The prefix of the keyframes of the late style sheet. */
const KEYFRAMES = 'm-'

/** The attribute of the root during the reveal of a change of the mode or the theme. */
const REVEAL = 'data-motion-reveal'

/** The class of a row that a new answer adds, and the variable of its place. */
const FRESH = 'motion-in'
const FRESH_INDEX = '--motion-index'

/** The most rows that rise in one after the other; the next ones rise with the last. */
const STAGGER = 8

/** The longest wait between a click on a link and the move that it starts, for a browser that does not say where a move goes. */
const CLICK_TO_MOVE = 1_000

/** The places of the rows that a list did not show before, in their order; none for a list seen for the first time. */
export function freshRows(
    before: ReadonlySet<string> | undefined,
    keys: readonly string[]
): number[] {
    if (before === undefined) return []
    return keys.flatMap((key, index) => (before.has(key) ? [] : [index]))
}

/** The radius of the circle of the reveal: from the control to the farthest corner of the screen. */
export function revealRadius(x: number, y: number, width: number, height: number): number {
    return Math.hypot(Math.max(x, width - x), Math.max(y, height - y))
}

/** True when the reader asks for less motion, now. */
function reduced(window: Window & typeof globalThis): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Starts the motion on a page. */
export function startMotion(window: Window & typeof globalThis, sheet: string): void {
    const document = window.document
    if (reduced(window)) return
    if (document.querySelector(`link[${MOTION_SHEET}]`) !== null) return
    afterFirstPicture(window, () => {
        if (document.querySelector(`link[${MOTION_SHEET}]`) === null) linkSheet(document, sheet)
    })
    watchMoves(window)
    watchChanges(window)
    watchResults(window)
    fadeLateImages(window)
    document.addEventListener('touchstart', () => undefined, { passive: true })
}

/**
 * Runs once the page has shown its first picture, as the browser measures it
 * (the first contentful paint: `load` can come before it); in a browser with
 * no such measure, after the next frame.
 */
function afterFirstPicture(window: Window & typeof globalThis, run: () => void): void {
    let done = false
    const once = (): void => {
        if (done) return
        done = true
        run()
    }
    const paints = window.PerformanceObserver as typeof PerformanceObserver | undefined
    // An older browser has no list of the entries that it measures.
    const measured: unknown = paints?.supportedEntryTypes
    if (paints === undefined || !Array.isArray(measured) || !measured.includes('paint')) {
        window.requestAnimationFrame(() => {
            window.setTimeout(once, 0)
        })
        return
    }
    if (window.performance.getEntriesByName('first-contentful-paint').length > 0) {
        once()
        return
    }
    const observer = new paints((list) => {
        if (list.getEntriesByName('first-contentful-paint').length === 0) return
        observer.disconnect()
        once()
    })
    observer.observe({ type: 'paint', buffered: true })
}

/** Links the late style sheet. A part that is open when it arrives keeps still. */
function linkSheet(document: Document, sheet: string): void {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = sheet
    link.setAttribute(MOTION_SHEET, '')
    link.addEventListener(
        'load',
        () => {
            const timeline = document.timeline
            for (const animation of document.getAnimations()) {
                const name = (animation as Partial<CSSAnimation>).animationName ?? ''
                if (name.startsWith(KEYFRAMES) && animation.timeline === timeline) {
                    animation.finish()
                }
            }
        },
        { once: true }
    )
    document.head.append(link)
}

/** What a browser says of a move between two pages (`pageswap`). */
interface PageSwap extends Event {
    readonly viewTransition: unknown
    readonly activation?: { readonly entry: { readonly url: string | null } } | null
}

/** The part of a link that shows the title of a note: the first line of a card, or the link. */
function titleOf(window: Window & typeof globalThis, link: HTMLAnchorElement): HTMLElement {
    const first = link.firstElementChild
    return link.classList.contains('card-link') && first instanceof window.HTMLElement
        ? first
        : link
}

/** title-morph: the old page names the title of the card that leads to the note. */
function watchMoves(window: Window & typeof globalThis): void {
    const document = window.document
    let clicked: { link: HTMLAnchorElement; at: number } | undefined
    const named: HTMLElement[] = []
    document.addEventListener(
        'click',
        (event) => {
            const target = event.target
            const link = target instanceof window.Element ? target.closest('a[href]') : null
            clicked =
                link instanceof window.HTMLAnchorElement ? { link, at: event.timeStamp } : undefined
        },
        true
    )
    const name = (element: HTMLElement, value: string): void => {
        element.style.viewTransitionName = value
        named.push(element)
    }
    window.addEventListener('pageswap', (event) => {
        const swap = event as PageSwap
        if (swap.viewTransition === null || swap.viewTransition === undefined) return
        // The title of the page moves only to the note of its card: a move to another note
        // would carry it from wherever the reader left it.
        const heading = document.querySelector<HTMLElement>('h1[data-note-title]')
        if (heading !== null) name(heading, 'none')
        const to = swap.activation?.entry.url
        const link = clicked?.link
        const leads =
            link !== undefined &&
            (to === undefined || to === null
                ? swap.timeStamp - (clicked?.at ?? 0) < CLICK_TO_MOVE
                : link.href === to)
        if (link === undefined || !leads) return
        const title = titleOf(window, link)
        // A title on two lines is two boxes: one box, so the browser takes its picture.
        if (title !== link) title.style.display = 'inline-block'
        name(title, TITLE_NAME)
    })
    // The back and forward cache can give back a page that a move left named.
    window.addEventListener('pageshow', (event) => {
        if (!event.persisted) return
        for (const element of named.splice(0)) {
            element.style.viewTransitionName = ''
            element.style.display = ''
        }
    })
}

/** A change of the mode or the theme, as a function that makes it, and the control that asked for it. */
interface Change {
    readonly at: Element
    readonly run: () => void
}

/** The change that an event of a control of the mode or the theme asks for, before it is made. */
function changeOf(window: Window & typeof globalThis, event: Event): Change | undefined {
    const root = window.document.documentElement
    const target = event.target
    if (!(target instanceof window.Element)) return undefined
    if (event.type === 'click') {
        const button = target.closest('button[data-mode-switch]')
        if (!(button instanceof window.HTMLButtonElement)) return undefined
        return {
            at: button,
            run: () => {
                button.click()
            }
        }
    }
    if (target instanceof window.HTMLSelectElement && target.matches('[data-design-switch]')) {
        const wanted = target.value
        target.value = root.dataset['design'] ?? 'aurora'
        return {
            at: target,
            run: () => {
                target.value = wanted
                target.dispatchEvent(new window.Event('change', { bubbles: true }))
            }
        }
    }
    if (
        target instanceof window.HTMLInputElement &&
        target.matches('[data-mode-choice], [data-design-choice]')
    ) {
        const current = target.matches('[data-mode-choice]')
            ? root.dataset['theme'] === 'light'
                ? 'light'
                : 'dark'
            : (root.dataset['design'] ?? 'aurora')
        if (target.value === current) return undefined
        // The choice before the change shows in the old picture.
        target.checked = false
        for (const other of window.document.querySelectorAll<HTMLInputElement>(
            `input[name="${target.name}"]`
        )) {
            other.checked = other.value === current
        }
        return {
            at: target.closest('label') ?? target,
            run: () => {
                target.checked = true
                target.dispatchEvent(new window.Event('change', { bubbles: true }))
            }
        }
    }
    return undefined
}

/** The milliseconds of a motion token of the page (`--duration-sweep`: `320ms`). */
function tokenMs(window: Window & typeof globalThis, token: string): number {
    const value = window.getComputedStyle(window.document.documentElement).getPropertyValue(token)
    const number = Number.parseFloat(value)
    return Number.isFinite(number) ? (value.trim().endsWith('ms') ? number : number * 1_000) : 0
}

/** theme-reveal: the new mode or theme shows in a circle that grows from its control. */
function watchChanges(window: Window & typeof globalThis): void {
    const document = window.document
    const root = document.documentElement
    let replaying = false
    const onEvent = (event: Event): void => {
        // The setting is read at each change: a reader can ask for less motion at any time.
        if (replaying || reduced(window) || typeof document.startViewTransition !== 'function') {
            return
        }
        const change = changeOf(window, event)
        if (change === undefined) return
        event.stopImmediatePropagation()
        if (event.type === 'click') event.preventDefault()
        const box = change.at.getBoundingClientRect()
        const x = box.left + box.width / 2
        const y = box.top + box.height / 2
        const done = (): void => {
            root.removeAttribute(REVEAL)
        }
        const update = (): void => {
            replaying = true
            try {
                change.run()
            } finally {
                replaying = false
            }
        }
        root.setAttribute(REVEAL, '')
        let transition: ViewTransition
        try {
            transition = document.startViewTransition(update)
        } catch {
            // No transition (another one runs, a page that is hidden): the change all the same.
            done()
            update()
            return
        }
        // A failure in the change is the one of the change: no promise of the transition stays unhandled.
        transition.updateCallbackDone.catch(() => undefined)
        const radius = revealRadius(x, y, window.innerWidth, window.innerHeight)
        const at = `at ${String(x)}px ${String(y)}px`
        transition.ready.then(
            () => {
                root.animate(
                    { clipPath: [`circle(0px ${at})`, `circle(${String(radius)}px ${at})`] },
                    {
                        // The sweep of the theme, a little longer: Signal moves faster than Aurora.
                        duration: tokenMs(window, '--duration-sweep') * 1.3,
                        easing:
                            window
                                .getComputedStyle(root)
                                .getPropertyValue('--ease-standard')
                                .trim() || 'ease',
                        pseudoElement: '::view-transition-new(root)'
                    }
                )
            },
            () => undefined
        )
        transition.finished.then(done, done)
    }
    document.addEventListener('click', onEvent, true)
    document.addEventListener('change', onEvent, true)
}

/** The key of a row of answers: the address of its link, else its text. */
function keyOf(row: Element): string {
    const link = row.querySelector('a[href]')
    return link?.getAttribute('href') ?? row.textContent.trim()
}

/** palette-results, search-results: the rows that a new answer adds rise in. */
function watchResults(window: Window & typeof globalThis): void {
    const document = window.document
    const seen = new WeakMap<Element, Set<string>>()
    const mark = (list: Element, rows: readonly Element[]): void => {
        const keys = rows.map(keyOf)
        const fresh = freshRows(seen.get(list), keys)
        fresh.forEach((place, order) => {
            const row = rows[place]
            if (!(row instanceof window.HTMLElement)) return
            row.classList.add(FRESH)
            row.style.setProperty(FRESH_INDEX, String(Math.min(order, STAGGER)))
        })
        seen.set(list, new Set(keys))
    }
    // The lists of the search page: empty at the start, so their first answers rise in.
    for (const list of document.querySelectorAll('[data-search-list]')) {
        seen.set(list, new Set())
        new window.MutationObserver(() => {
            mark(list, [...list.children])
        }).observe(list, { childList: true })
    }
    // The list of the palette, once the palette is in the page: its first list does not move.
    const palette = (list: Element): void => {
        mark(list, [...list.querySelectorAll('.palette-option')])
        new window.MutationObserver(() => {
            mark(list, [...list.querySelectorAll('.palette-option')])
        }).observe(list, { childList: true })
    }
    const found = document.querySelector('.palette-list')
    if (found !== null) {
        palette(found)
        return
    }
    const body = new window.MutationObserver(() => {
        const list = document.querySelector('.palette-list')
        if (list === null) return
        body.disconnect()
        palette(list)
    })
    body.observe(document.body, { childList: true })
}

/** image-fade: an image of the text that loads late, out of view, fades in. */
function fadeLateImages(window: Window & typeof globalThis): void {
    for (const image of window.document.querySelectorAll<HTMLImageElement>(
        'main img[loading="lazy"]'
    )) {
        if (image.complete) continue
        const box = image.getBoundingClientRect()
        if (box.bottom > 0 && box.top < window.innerHeight) continue
        image.classList.add('motion-image')
        const show = (): void => {
            image.classList.add('motion-shown')
        }
        image.addEventListener('load', show, { once: true })
        image.addEventListener('error', show, { once: true })
    }
}
