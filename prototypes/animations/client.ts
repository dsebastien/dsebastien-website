// The script of the prototype of issue 153: the panel of the candidate
// animations, the switches that the style sheet and the graph read, and the
// animations that need a script (the moves between pages, the change of the
// theme and of the mode, the results that arrive, the images). The server
// adds it to the head of every page, as a classic script, so its handlers of
// `pagereveal` run before the first picture of a page.
//
// Each entry has a token in the attribute `data-a` of the root: the style
// sheet reads `html[data-a~='id']`, the graph view of the prototype reads the
// same attribute. The choices persist in the local storage of the address.

interface Entry {
    readonly id: string
    readonly name: string
    readonly where: string
    readonly kind: 'CSS' | 'Script' | 'CSS and script'
    readonly group: 'Site' | 'Graph'
    /** True when the animation runs only once per page: the panel offers a replay. */
    readonly replay?: boolean
}

const ENTRIES: readonly Entry[] = [
    {
        id: 'page-fade',
        name: 'Cross-fade between pages',
        where: 'Follow any link of the site; the header stays still.',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'title-morph',
        name: 'Title of a list entry becomes the note title',
        where: 'Open a note from a list (home, recent, a type), then go back.',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'nav-direction',
        name: 'Direction of a move: forward left, back right',
        where: 'Open a note, then use Back and Forward of the browser.',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'fold-fade',
        name: 'Folding blocks: the content rises in',
        where: 'Open Properties, the outline or the local graph of a note (wide screen).',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'fold-height',
        name: 'Folding blocks: smooth height, open and close',
        where: 'Open and close Properties or the local graph of a note (wide screen).',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'sheets',
        name: 'Sheets of a phone drop in',
        where: 'On a phone, tap a button of the title band of a note (outline, properties, graph).',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'popovers',
        name: 'Small panels pop',
        where: 'Appearance (phone), reader settings, the filters and the answers of the graph.',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'palette-open',
        name: 'Command palette opens and closes',
        where: 'Press Ctrl+K or the Search button, then Escape.',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'palette-results',
        name: 'Palette: new results rise in',
        where: 'Type in the palette; only the rows that are new move.',
        kind: 'Script',
        group: 'Site'
    },
    {
        id: 'search-results',
        name: 'Search page: new results rise in',
        where: 'Type on /-/search.',
        kind: 'Script',
        group: 'Site'
    },
    {
        id: 'cards-hover',
        name: 'Cards lift under a mouse',
        where: 'Move a mouse over the cards of the home page (no effect on a touch screen).',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'press',
        name: 'Press feedback on buttons, chips, cards',
        where: 'Press and hold a button, a chip or a card, with a finger or a mouse.',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'theme-reveal',
        name: 'Theme and mode: circular reveal from the control',
        where: 'Change the mode or the theme in the header (Appearance on a phone).',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'theme-fade',
        name: 'Theme and mode: soft cross-fade',
        where: 'Change the mode or the theme (the reveal wins when both are on).',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'header-scroll',
        name: 'Header shadow grows as the page scrolls',
        where: 'Scroll any page from its top.',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'bars',
        name: 'Section bar and newsletter bar slide in',
        where: 'Scroll a long note: the section bar (phone) and the newsletter bar.',
        kind: 'CSS',
        group: 'Site'
    },
    {
        id: 'image-fade',
        name: 'Late images fade in',
        where: 'Scroll a note with pictures (not the first picture).',
        kind: 'CSS and script',
        group: 'Site'
    },
    {
        id: 'graph-intro',
        name: 'Graph: the clusters grow in, largest first',
        where: 'Open /-/graph.',
        kind: 'Script',
        group: 'Graph',
        replay: true
    },
    {
        id: 'local-intro',
        name: 'Local graph: the neighbors spread out from the note',
        where: 'Open the local graph of a note.',
        kind: 'Script',
        group: 'Graph',
        replay: true
    },
    {
        id: 'graph-ease',
        name: 'Graph: eased zoom and pan for keys, Reset, Fit',
        where: 'Arrow keys, + and -, 0, Reset, a filter (the wheel and a finger stay direct).',
        kind: 'Script',
        group: 'Graph'
    },
    {
        id: 'graph-fly',
        name: 'Graph: a search answer flies to its note',
        where: 'Search a title in /-/graph and pick an answer.',
        kind: 'Script',
        group: 'Graph'
    },
    {
        id: 'graph-highlight',
        name: 'Graph: the neighborhood fades in and out',
        where: 'Move a mouse over a node, tap a node, or focus an answer (both graphs).',
        kind: 'Script',
        group: 'Graph'
    },
    {
        id: 'graph-card',
        name: 'Graph: the card of a node pops',
        where: 'Tap or click a node (both graphs).',
        kind: 'CSS',
        group: 'Graph'
    },
    {
        id: 'graph-filter',
        name: 'Graph: a filter change cross-fades',
        where: 'Change a note type or a folder in the filters of /-/graph.',
        kind: 'Script',
        group: 'Graph'
    },
    {
        id: 'graph-labels',
        name: 'Graph: labels fade in at their zoom level',
        where: 'Zoom in and out on /-/graph or a local graph.',
        kind: 'Script',
        group: 'Graph'
    },
    {
        id: 'graph-turn',
        name: 'Graph: the clusters glide when a phone turns',
        where: 'On a phone, turn it while /-/graph shows.',
        kind: 'Script',
        group: 'Graph'
    }
]

/** The first set that the README recommends. */
const RECOMMENDED: readonly string[] = [
    'page-fade',
    'title-morph',
    'fold-fade',
    'sheets',
    'popovers',
    'palette-open',
    'search-results',
    'press',
    'theme-reveal',
    'graph-intro',
    'local-intro',
    'graph-ease',
    'graph-fly',
    'graph-highlight',
    'graph-card',
    'graph-labels'
]

const KEY = 'proto-153'
const root = document.documentElement
const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)')

interface State {
    on: string[]
    slow: boolean
}

function load(): State {
    try {
        const raw = localStorage.getItem(KEY)
        if (raw !== null) {
            const parsed = JSON.parse(raw) as Partial<State>
            return {
                on: Array.isArray(parsed.on)
                    ? parsed.on.filter((id) => typeof id === 'string')
                    : [],
                slow: parsed.slow === true
            }
        }
    } catch {
        // A private window without storage: the defaults.
    }
    return { on: [], slow: false }
}

const state = load()

function save(): void {
    try {
        localStorage.setItem(KEY, JSON.stringify(state))
    } catch {
        // Nothing to keep.
    }
}

function apply(): void {
    root.dataset['a'] = state.on.join(' ')
    root.toggleAttribute('data-a-slow', state.slow)
}

apply()

/** True when an entry is on and the reader accepts motion. */
function on(id: string): boolean {
    return !reducedQuery.matches && state.on.includes(id)
}

/** The factor of the durations: 4 in the slower mode. */
function k(): number {
    return state.slow ? 4 : 1
}

// ---------- The service worker of the site: not in the prototype ----------

if ('serviceWorker' in navigator) {
    // The server answers 404 for the worker; this keeps the browser from asking.
    navigator.serviceWorker.register = () =>
        Promise.reject(new Error('No service worker in the prototype'))
}

// ---------- The moves between pages ----------

const NAV_ENTRIES = ['page-fade', 'title-morph', 'nav-direction']
const TITLE = 'a-title'
const MORPH_KEY = 'proto-153-morph'

interface WithNavigation {
    navigation?: { activation?: NavigationActivation | null }
}

let lastLink: HTMLAnchorElement | undefined

document.addEventListener(
    'click',
    (event) => {
        const target = event.target
        if (target instanceof Element) {
            const link = target.closest('a[href]')
            if (link instanceof HTMLAnchorElement) lastLink = link
        }
    },
    true
)

/** The element that shows the title of a note in a link to it. */
function titleIn(link: HTMLAnchorElement): HTMLElement {
    if (link.classList.contains('card-link')) {
        const first = link.firstElementChild
        if (first instanceof HTMLElement) return first
    }
    return link
}

function noteTitle(): HTMLElement | null {
    return document.querySelector<HTMLElement>('h1[data-note-title]')
}

function navOn(): boolean {
    return NAV_ENTRIES.some(on)
}

window.addEventListener('pageswap', (event) => {
    const transition = event.viewTransition
    if (transition === null) return
    if (!navOn()) {
        transition.skipTransition()
        return
    }
    root.dataset['aVt'] = 'nav'
    const to = event.activation?.entry.url
    if (!on('title-morph') || to === undefined || to === null) return
    // A list entry to its note: its title.
    if (lastLink !== undefined && lastLink.href === to) {
        const title = titleIn(lastLink)
        // A title on two lines is two boxes: one box, so the browser can take its picture.
        if (title !== lastLink) title.style.display = 'inline-block'
        title.style.viewTransitionName = TITLE
        try {
            sessionStorage.setItem(MORPH_KEY, to)
        } catch {
            // No morph.
        }
        return
    }
    // A note to a list: its title, which the list page names on its link to the note, if any.
    const title = noteTitle()
    if (title !== null) title.style.viewTransitionName = TITLE
})

window.addEventListener('pagereveal', (event) => {
    const transition = event.viewTransition
    if (transition === null) return
    if (!navOn()) {
        transition.skipTransition()
        return
    }
    root.dataset['aVt'] = 'nav'
    const activation = (globalThis as WithNavigation).navigation?.activation
    const from = activation?.from
    const back =
        activation?.navigationType === 'traverse' &&
        from !== null &&
        from !== undefined &&
        activation.entry.index < from.index
    root.dataset['aDir'] = back ? 'back' : 'forward'
    const named: HTMLElement[] = []
    if (on('title-morph')) {
        let wanted: string | null = null
        try {
            wanted = sessionStorage.getItem(MORPH_KEY)
            sessionStorage.removeItem(MORPH_KEY)
        } catch {
            // No morph.
        }
        const title = noteTitle()
        if (title !== null && wanted === location.href) {
            title.style.viewTransitionName = TITLE
            named.push(title)
        } else if (title === null && from?.url !== undefined && from.url !== null) {
            // Back on a list: the entry of the note that the reader leaves.
            const fromUrl = from.url
            const link = [...document.querySelectorAll<HTMLAnchorElement>('main a[href]')].find(
                (each) => each.href === fromUrl
            )
            if (link !== undefined) {
                const title = titleIn(link)
                title.style.viewTransitionName = TITLE
                named.push(title)
            }
        }
    }
    const done = (): void => {
        delete root.dataset['aVt']
        delete root.dataset['aDir']
        for (const element of named) element.style.viewTransitionName = ''
    }
    transition.finished.then(done, done)
})

// The back and forward cache can restore a page that a move left marked.
window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    delete root.dataset['aVt']
    for (const element of document.querySelectorAll<HTMLElement>('[style*="view-transition"]')) {
        element.style.viewTransitionName = ''
        element.style.display = ''
    }
})

// ---------- The change of the theme and of the mode ----------

let replaying = false

/** The control and the change that it asks, as a function to run in the transition. */
function themeChange(event: Event): { at: Element; run: () => void } | undefined {
    const target = event.target
    if (!(target instanceof Element)) return undefined
    if (event.type === 'click') {
        const button = target.closest('button[data-mode-switch]')
        if (!(button instanceof HTMLButtonElement)) return undefined
        return {
            at: button,
            run: () => {
                button.click()
            }
        }
    }
    if (target instanceof HTMLSelectElement && target.matches('[data-design-switch]')) {
        const wanted = target.value
        target.value = root.dataset['design'] ?? 'aurora'
        return {
            at: target,
            run: () => {
                target.value = wanted
                target.dispatchEvent(new Event('change', { bubbles: true }))
            }
        }
    }
    if (
        target instanceof HTMLInputElement &&
        target.matches('[data-mode-choice], [data-design-choice]')
    ) {
        const isMode = target.matches('[data-mode-choice]')
        const current = isMode
            ? root.dataset['theme'] === 'light'
                ? 'light'
                : 'dark'
            : (root.dataset['design'] ?? 'aurora')
        if (target.value === current) return undefined
        target.checked = false
        const before = document.querySelector<HTMLInputElement>(
            `input[name="${target.name}"][value="${current}"]`
        )
        if (before !== null) before.checked = true
        return {
            at: target.closest('label') ?? target,
            run: () => {
                target.checked = true
                target.dispatchEvent(new Event('change', { bubbles: true }))
            }
        }
    }
    return undefined
}

function onThemeEvent(event: Event): void {
    if (replaying) return
    const reveal = on('theme-reveal')
    if (!reveal && !on('theme-fade')) return
    if (typeof document.startViewTransition !== 'function') return
    const change = themeChange(event)
    if (change === undefined) return
    event.stopImmediatePropagation()
    if (event.type === 'click') event.preventDefault()
    const box = change.at.getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    root.dataset['aVt'] = reveal ? 'reveal' : 'fade'
    const transition = document.startViewTransition(() => {
        replaying = true
        try {
            change.run()
        } finally {
            replaying = false
        }
    })
    if (reveal) {
        const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
        transition.ready.then(
            () => {
                root.animate(
                    {
                        clipPath: [
                            `circle(0px at ${String(x)}px ${String(y)}px)`,
                            `circle(${String(radius)}px at ${String(x)}px ${String(y)}px)`
                        ]
                    },
                    {
                        duration: 420 * k(),
                        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                        pseudoElement: '::view-transition-new(root)'
                    }
                )
            },
            () => undefined
        )
    }
    const done = (): void => {
        delete root.dataset['aVt']
    }
    transition.finished.then(done, done)
}

document.addEventListener('click', onThemeEvent, true)
document.addEventListener('change', onThemeEvent, true)

// ---------- The results that arrive: the palette and the search page ----------

const seen = new WeakMap<Element, Set<string>>()

function keyOf(row: Element): string {
    const link = row.querySelector('a[href]')
    if (link instanceof HTMLAnchorElement) return link.href
    return row.textContent.trim()
}

function markNew(list: Element, rowSelector: string): void {
    const rows = [...list.querySelectorAll(rowSelector)]
    const before = seen.get(list)
    const now = new Set<string>()
    let index = 0
    for (const row of rows) {
        const key = keyOf(row)
        now.add(key)
        if (before !== undefined && !before.has(key) && row instanceof HTMLElement) {
            row.classList.add('a-in')
            row.style.setProperty('--a-i', String(Math.min(index, 8)))
            index += 1
        }
    }
    // A list seen for the first time (the palette that opens) does not move: its panel does.
    seen.set(list, now)
}

function watchResults(): void {
    const lists = new Set<Element>()
    new MutationObserver((records) => {
        lists.clear()
        for (const record of records) {
            const target = record.target
            if (!(target instanceof Element)) continue
            const palette = target.closest('.palette-list')
            if (palette !== null) {
                lists.add(palette)
                continue
            }
            if (target.querySelector('.search-result') !== null || target.matches('ol, ul')) {
                lists.add(target)
            }
        }
        for (const list of lists) {
            if (list.matches('.palette-list')) {
                if (on('palette-results')) markNew(list, '.palette-option')
                else seen.delete(list)
            } else if (list.querySelector(':scope > .search-result') !== null) {
                if (on('search-results')) markNew(list, ':scope > .search-result')
                else seen.delete(list)
            }
        }
    }).observe(document.body, { childList: true, subtree: true })
    // An empty list counts as seen, so its first answers rise in.
    for (const list of document.querySelectorAll('.palette-list, main ol, main ul')) {
        seen.set(list, new Set())
    }
}

// ---------- Images that load late ----------

function watchImages(): void {
    if (!on('image-fade')) return
    // The first picture of a note loads at once with a high priority (R57):
    // it never fades, or the paint of the largest element would wait for it.
    for (const image of document.querySelectorAll<HTMLImageElement>('main img[loading="lazy"]')) {
        if (image.complete) continue
        image.classList.add('a-img')
        const show = (): void => {
            image.classList.add('a-img-on')
        }
        image.addEventListener('load', show, { once: true })
        image.addEventListener('error', show, { once: true })
    }
}

// ---------- The press on a touch screen ----------

// iOS Safari applies `:active` only when a touch listener is on the page.
document.addEventListener('touchstart', () => undefined, { passive: true })

// ---------- The panel ----------

function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag)
    made.className = className
    if (text !== undefined) made.textContent = text
    return made
}

function choicesText(): string {
    const lines = ['Issue 153, my choices of animations:', '']
    for (const entry of ENTRIES) {
        const mark = state.on.includes(entry.id) ? 'ON ' : 'off'
        lines.push(`${mark}  ${entry.id}  (${entry.name})`)
    }
    lines.push('', `Slower mode: ${state.slow ? 'on' : 'off'}`)
    return lines.join('\n')
}

function buildPanel(): void {
    const fab = element('button', 'a-proto-fab')
    fab.type = 'button'
    fab.setAttribute('aria-label', 'Animations of the prototype')
    fab.title = 'Animations of the prototype (issue 153)'
    fab.setAttribute('aria-expanded', 'false')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('width', '20')
    svg.setAttribute('height', '20')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z')
    path.setAttribute('fill', 'currentColor')
    svg.append(path)
    fab.append(svg)

    const panel = element('div', 'a-proto-panel')
    panel.id = 'a-proto-panel'
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', 'Animations of the prototype')
    panel.hidden = true
    fab.setAttribute('aria-controls', panel.id)

    const head = element('div', 'a-proto-head')
    const title = element('p', 'a-proto-title', 'Animations (153)')
    const close = element('button', 'a-proto-button', 'Close')
    close.type = 'button'
    head.append(title, close)

    const actions = element('div', 'a-proto-head')
    const allOn = element('button', 'a-proto-button', 'All on')
    const allOff = element('button', 'a-proto-button', 'All off')
    const recommended = element('button', 'a-proto-button', 'First set')
    recommended.title = 'The first set that the README recommends'
    const slow = element('button', 'a-proto-button', 'Slower ×4')
    const copy = element('button', 'a-proto-button', 'Copy my choices')
    for (const button of [allOn, allOff, recommended, slow, copy]) button.type = 'button'
    actions.append(allOn, allOff, recommended, slow, copy)

    const notice = element('p', 'a-proto-note')
    const output = element('textarea', 'a-proto-copy')
    output.readOnly = true
    output.hidden = true
    output.setAttribute('aria-label', 'My choices, as text')

    const list = element('ul', 'a-proto-list')
    const boxes = new Map<string, HTMLInputElement>()
    let group = ''
    for (const entry of ENTRIES) {
        if (entry.group !== group) {
            group = entry.group
            list.append(element('li', 'a-proto-group', group))
        }
        const item = element('li', '')
        const label = element('label', 'a-proto-entry')
        const box = element('input', '')
        box.type = 'checkbox'
        box.checked = state.on.includes(entry.id)
        box.addEventListener('change', () => {
            state.on = box.checked
                ? [...state.on.filter((id) => id !== entry.id), entry.id]
                : state.on.filter((id) => id !== entry.id)
            save()
            apply()
            if (box.checked && entry.id === 'image-fade') watchImages()
        })
        boxes.set(entry.id, box)
        const text = element('span', '')
        text.append(
            element('span', 'a-proto-name', entry.name),
            element('span', 'a-proto-where', entry.where),
            element('span', 'a-proto-kind', `${entry.kind} · ${entry.id}`)
        )
        if (entry.replay === true) {
            const replay = element('button', 'a-proto-button a-proto-replay', 'Replay')
            replay.type = 'button'
            replay.addEventListener('click', (event) => {
                event.preventDefault()
                dispatchEvent(new CustomEvent('a-replay', { detail: entry.id }))
            })
            text.append(replay)
        }
        label.append(box, text)
        item.append(label)
        list.append(item)
    }

    const sync = (): void => {
        for (const [id, box] of boxes) box.checked = state.on.includes(id)
        slow.setAttribute('aria-pressed', String(state.slow))
        if (reducedQuery.matches) {
            notice.textContent =
                'Your system asks for less motion: every entry is off, whatever its switch.'
            notice.dataset['warn'] = ''
        } else {
            notice.textContent = `${String(state.on.length)} of ${String(ENTRIES.length)} on. The choices stay while you navigate.`
            delete notice.dataset['warn']
        }
    }
    const set = (ids: readonly string[]): void => {
        state.on = [...ids]
        save()
        apply()
        sync()
    }
    allOn.addEventListener('click', () => {
        set(ENTRIES.map((entry) => entry.id))
    })
    allOff.addEventListener('click', () => {
        set([])
    })
    recommended.addEventListener('click', () => {
        set(RECOMMENDED)
    })
    slow.addEventListener('click', () => {
        state.slow = !state.slow
        save()
        apply()
        sync()
    })
    copy.addEventListener('click', () => {
        const text = choicesText()
        output.value = text
        output.hidden = false
        output.focus()
        output.select()
        // The clipboard needs a secure address: a phone on the network gets the selected text.
        if (window.isSecureContext) {
            navigator.clipboard.writeText(text).then(
                () => {
                    copy.textContent = 'Copied'
                },
                () => {
                    copy.textContent = 'Select and copy'
                }
            )
        } else {
            copy.textContent = 'Select and copy'
        }
    })
    reducedQuery.addEventListener('change', sync)
    boxes.forEach((box) => {
        box.addEventListener('change', sync)
    })

    const open = (shown: boolean): void => {
        panel.hidden = !shown
        fab.hidden = shown
        fab.setAttribute('aria-expanded', String(shown))
        if (shown) {
            sync()
            close.focus({ preventScroll: true })
        } else {
            output.hidden = true
            copy.textContent = 'Copy my choices'
            fab.focus({ preventScroll: true })
        }
    }
    fab.addEventListener('click', () => {
        open(true)
    })
    close.addEventListener('click', () => {
        open(false)
    })
    panel.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.stopPropagation()
            open(false)
        }
    })
    panel.append(head, actions, notice, list, output)
    document.body.append(fab, panel)
    sync()
}

function start(): void {
    buildPanel()
    watchResults()
    watchImages()
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true })
} else {
    start()
}
