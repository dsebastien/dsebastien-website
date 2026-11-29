import { showCard, startCard } from './card.ts'
import { colorsOf, GraphView } from './view.ts'

// The picture of the local graph of a note (issue 52, PAGE-06, R115): the
// note in the middle and its neighbors around it, from the list of the
// neighbors that the page holds as links (so the picture needs no data file).
// The neighbors sit on rings, in the order of the list: no physics. A tap or
// a click on a neighbor shows its card, as on the global graph.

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
            label: (node) => (node === 0 ? title : (links[node - 1]?.textContent ?? ''))
        },
        {
            movable: false,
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
    new MutationObserver(() => {
        view.recolor()
    }).observe(document.documentElement, {
        attributeFilter: ['data-theme', 'data-design']
    })
    block.dataset['graphReady'] = ''
    return view
}
