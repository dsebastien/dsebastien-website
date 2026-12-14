import { showCard, startCard } from './card.ts'
import { startFullScreen } from './full-screen.ts'
import { colorsOf, GraphView } from './view.ts'
import { ZOOM_STEP } from './transform.ts'
import { leavePanel } from '../sheet-mode.ts'

// The picture of the local graph of a note (issue 52, PAGE-06, R115): the
// note in the middle and its neighbors around it, from the list of the
// neighbors that the page holds as links (so the picture needs no data file).
// The neighbors sit on rings, in the order of the list: no physics. A tap or
// a click on a neighbor shows its card, as on the global graph, and a double
// click or a double tap opens its note (issue 206). The picture
// zooms and pans as the global graph does, has buttons for the zoom, the
// whole graph and the full screen, and a pointer over an entry of the list
// or its focus lights its node (issue 150, R122). The size of a node follows
// its own number of neighbors in the global graph (`data-graph-degree`).

/** The neighbors on the first ring; each next ring holds more. */
const FIRST_RING = 12

/** Draws the local graph of a block, one time. */
export function drawLocalGraph(block: HTMLElement): GraphView | undefined {
    const canvas = block.querySelector<HTMLCanvasElement>('[data-graph-canvas]')
    if (canvas === null) return undefined
    const links = [...block.querySelectorAll<HTMLAnchorElement>('[data-graph-neighbors] a')]
    const families: string[] = []
    const familyIndex = (family: string): number => {
        const known = families.indexOf(family)
        if (known >= 0) return known
        families.push(family)
        return families.length - 1
    }
    const count = links.length + 1
    const x = new Float32Array(count)
    const y = new Float32Array(count)
    const color = new Uint8Array(count)
    const degree = new Uint16Array(count)
    const degreeOf = (element: HTMLElement): number =>
        Math.min(Number(element.dataset['graphDegree'] ?? '0') || 0, 65_535)
    degree[0] = degreeOf(block)
    color[0] = familyIndex(block.dataset['graphFamily'] ?? 'others')
    // The rings: 12 neighbors on the first one, then 6 more on each next one.
    let ring = 1
    let first = 0
    let capacity = FIRST_RING
    links.forEach((link, index) => {
        if (index - first >= capacity) {
            first = index
            ring += 1
            capacity += 6
        }
        const onRing = Math.min(capacity, links.length - first)
        const angle = ((index - first) / onRing) * Math.PI * 2 - Math.PI / 2 + ring * 0.4
        x[index + 1] = Math.cos(angle) * ring * 100
        y[index + 1] = Math.sin(angle) * ring * 100
        color[index + 1] = familyIndex(link.dataset['graphFamily'] ?? 'others')
        degree[index + 1] = degreeOf(link)
    })
    const edges = new Uint32Array(links.length * 2)
    links.forEach((_, index) => {
        edges[index * 2] = 0
        edges[index * 2 + 1] = index + 1
    })
    const title = block.dataset['graphTitle'] ?? ''
    const card = block.querySelector<HTMLElement>('[data-graph-card]')
    const view = new GraphView(
        canvas,
        {
            count,
            x,
            y,
            color,
            edges,
            degree,
            label: (node) => (node === 0 ? title : (links[node - 1]?.textContent ?? ''))
        },
        {
            movable: true,
            wheelAlways: false,
            center: 0,
            colors: () => colorsOf(block, families),
            onSelect: (node) => {
                if (card === null) return
                const link = node === undefined || node === 0 ? undefined : links[node - 1]
                showCard(
                    card,
                    link === undefined
                        ? undefined
                        : {
                              title: link.textContent,
                              href: link.href,
                              type: link.dataset['graphType'],
                              family: link.dataset['graphFamily'] ?? 'others'
                          }
                )
            },
            // A double click or a double tap on a neighbor opens its note (issue 206);
            // the note of the page is already open. In the open sheet of a phone, the note
            // takes the place of the entry of the sheet in the history, as a link of the
            // sheet does (issue 253).
            onOpen: (node) => {
                const link = node === 0 ? undefined : links[node - 1]
                if (link === undefined) return
                const sheet = block.hasAttribute('data-sheet-open')
                if (!(sheet && leavePanel(window, link.href))) location.assign(link.href)
            }
        }
    )
    if (card !== null)
        startCard(
            card,
            () => {
                view.select(undefined)
            },
            block.querySelector('summary') ?? canvas
        )
    // The picture moves: it takes the focus and says how (no script, no focus stop).
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'application')
    canvas.setAttribute('aria-roledescription', 'graph')
    canvas.setAttribute(
        'aria-label',
        `${canvas.getAttribute('aria-label') ?? ''} Drag or use the arrow keys to move. Pinch, press plus or minus, or click it and scroll to zoom.`
    )
    // A pointer over an entry of the list, or its focus, lights its node.
    const list = block.querySelector<HTMLElement>('[data-graph-neighbors]')
    const entryOf = (target: EventTarget | null): number | undefined => {
        const link = target instanceof Element ? target.closest('a') : null
        const index = link === null ? -1 : links.indexOf(link)
        return index < 0 ? undefined : index + 1
    }
    list?.addEventListener('focusin', (event) => {
        view.preview(entryOf(event.target))
    })
    list?.addEventListener('focusout', () => {
        view.preview(undefined)
    })
    // A screen with no hover gets no such listener (the mobile rules, R95).
    if (matchMedia('(any-hover: hover)').matches) {
        list?.addEventListener('pointerover', (event) => {
            if (event.pointerType !== 'touch') view.preview(entryOf(event.target))
        })
        list?.addEventListener('pointerout', (event) => {
            if (event.pointerType !== 'touch') view.preview(undefined)
        })
    }
    block.querySelector('[data-graph-zoom="in"]')?.addEventListener('click', () => {
        view.zoomBy(ZOOM_STEP)
    })
    block.querySelector('[data-graph-zoom="out"]')?.addEventListener('click', () => {
        view.zoomBy(1 / ZOOM_STEP)
    })
    block.querySelector('[data-graph-fit]')?.addEventListener('click', () => {
        view.select(undefined)
        view.fit()
    })
    const full = block.querySelector<HTMLElement>('[data-graph-full]')
    if (full !== null) {
        const screen = startFullScreen(full, full.querySelector('[data-graph-fullscreen]'))
        // A block that closes (its summary, its sheet, the key) leaves the full screen.
        block.addEventListener('toggle', () => {
            if (block instanceof HTMLDetailsElement && !block.open) screen.leave()
        })
    }
    new MutationObserver(() => {
        view.recolor()
    }).observe(document.documentElement, {
        attributeFilter: ['data-theme', 'data-design']
    })
    block.dataset['graphReady'] = ''
    return view
}
