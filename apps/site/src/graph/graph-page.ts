import { foldedWords } from '../search/folded-words.ts'
import { showCard, startCard } from './card.ts'
import { startFullScreen } from './full-screen.ts'
import {
    decodeEdges,
    discsOf,
    filterFolderOf,
    graphDataFrom,
    graphPathsOf,
    NODE_FIELDS,
    type GraphData
} from './graph-format.ts'
import { colorsOf, GraphView, type ViewGraph } from './view.ts'

// The script of the global graph page (issue 52, GRAPH-01, R115). It loads
// the data file of the build, draws it on the canvas and runs the controls:
// the search (a title that the reader picks is selected and centered), the
// filters (the families of note types and the folders), the reset of the
// view, the full screen and the card of a node (issue 150, R122: a pointer
// over an answer of the search, or its focus, lights its node). The controls
// are in the HTML: with no script the page says that the graph needs
// JavaScript and links to the lists. The graph draws as a map of its
// clusters (issue 152, R123); the panel of the filters is its legend, open
// from the first view on a wide screen.

/** How many answers the search of the graph shows. */
const ANSWERS = 8

/** The mark of the time when the first picture is drawn (PROTO-09). */
export const FIRST_PICTURE_MARK = 'graph-first-picture'

/** The label of the cluster of the loose notes: the small parts with no large neighbor. */
export const LOOSE_LABEL = 'Notes with few links'

/** A screen where the legend is open from the first view, beside the picture. */
const WIDE = '(min-width: 64rem)'

/** The graph of the data file, as the view draws it. */
function viewGraphOf(data: GraphData): ViewGraph {
    const count = data.titles.length
    const x = new Float32Array(count)
    const y = new Float32Array(count)
    const color = new Uint8Array(count)
    const others = data.families.indexOf('others')
    for (let node = 0; node < count; node += 1) {
        const base = node * NODE_FIELDS
        x[node] = data.nodes[base] ?? 0
        y[node] = data.nodes[base + 1] ?? 0
        const type = data.nodes[base + 2] ?? -1
        color[node] = type < 0 ? others : (data.types[type]?.[1] ?? others)
    }
    // The clusters, and the places of the tall arrangement: a node moves with its disc.
    const discs = discsOf(data)
    const of = Uint16Array.from(data.clusters)
    const tallX = new Float32Array(count)
    const tallY = new Float32Array(count)
    for (let node = 0; node < count; node += 1) {
        const disc = discs[of[node] ?? 0]
        tallX[node] = (x[node] ?? 0) + (disc === undefined ? 0 : disc.tallX - disc.x)
        tallY[node] = (y[node] ?? 0) + (disc === undefined ? 0 : disc.tallY - disc.y)
    }
    return {
        count,
        x,
        y,
        color,
        edges: decodeEdges(data.edges),
        label: (node) => data.titles[node] ?? '',
        clusters: {
            of,
            discs,
            tallX,
            tallY,
            label: (cluster) => {
                const node = discs[cluster]?.label ?? -1
                return node < 0 ? LOOSE_LABEL : (data.titles[node] ?? '')
            }
        }
    }
}

/** A count with its noun: "1 note", "2 notes". */
export function countOf(count: number, one: string, many: string): string {
    return `${count.toLocaleString('en')} ${count === 1 ? one : many}`
}

/** The nodes whose titles answer a query: each word starts a word of the title. */
export function answersOf(
    query: string,
    words: readonly (readonly string[])[],
    visible: Uint8Array
): number[] {
    const wanted = foldedWords(query)
    if (wanted.length === 0) return []
    const found: number[] = []
    for (let node = 0; node < words.length && found.length < 200; node += 1) {
        if (visible[node] !== 1) continue
        const own = words[node] ?? []
        if (wanted.every((word) => own.some((part) => part.startsWith(word)))) found.push(node)
    }
    return found
}

/** Starts the graph page. */
export async function startGraphPage(document: Document): Promise<void> {
    const root = document.querySelector<HTMLElement>('[data-graph]')
    if (root === null) return
    const canvas = root.querySelector<HTMLCanvasElement>('[data-graph-canvas]')
    if (canvas === null) return
    const status = root.querySelector<HTMLElement>('[data-graph-status]')
    const say = (text: string): void => {
        if (status !== null) status.textContent = text
    }
    const failed = (): void => {
        say('The graph could not load. Reload the page to try again.')
    }
    let data: GraphData
    try {
        const response = await fetch(root.dataset['graphData'] ?? '')
        if (!response.ok) throw new Error(String(response.status))
        data = graphDataFrom(await response.json())
    } catch {
        failed()
        return
    }
    let graph: ViewGraph
    let paths: string[]
    try {
        graph = viewGraphOf(data)
        paths = graphPathsOf(data)
    } catch {
        failed()
        return
    }
    // The folder of the filter of each folder of the notes (its first two levels).
    const filterFolders = data.folders.map(filterFolderOf)
    const card = root.querySelector<HTMLElement>('[data-graph-card]')
    const familyOf = (node: number): string => data.families[graph.color[node] ?? 0] ?? 'others'
    const typeOf = (node: number): string | undefined => {
        const type = data.nodes[node * NODE_FIELDS + 2] ?? -1
        return type < 0 ? undefined : data.types[type]?.[0]
    }
    const cardOf = (node: number) => ({
        title: data.titles[node] ?? '',
        href: paths[node] ?? '/',
        type: typeOf(node),
        family: familyOf(node)
    })
    // A picture that cannot start (a canvas that cannot draw, a state that
    // the view cannot read) says so, never an empty canvas (issue 152).
    let view: GraphView
    try {
        view = new GraphView(canvas, graph, {
            movable: true,
            colors: () => colorsOf(root, data.families, true),
            onSelect: (node) => {
                if (card !== null) showCard(card, node === undefined ? undefined : cardOf(node))
            }
        })
    } catch {
        failed()
        return
    }
    if (card !== null)
        startCard(
            card,
            () => {
                view.select(undefined)
            },
            canvas
        )
    root.dataset['graphReady'] = ''
    performance.mark(FIRST_PICTURE_MARK)
    // The theme and the mode change the colors.
    new MutationObserver(() => {
        view.recolor()
    }).observe(document.documentElement, {
        attributeFilter: ['data-theme', 'data-design']
    })
    const edges = graph.edges.length / 2
    const counted = (shown: number): string =>
        `${shown.toLocaleString('en')} of ${countOf(graph.count, 'note', 'notes')}, ${countOf(edges, 'link', 'links')} in all.`
    say(counted(graph.count))

    // The filters: the families of note types and the folders.
    let visible = new Uint8Array(graph.count).fill(1)
    const filters = root.querySelector<HTMLElement>('[data-graph-filters]')
    const folder = root.querySelector<HTMLSelectElement>('[data-graph-folder]')
    const applyFilters = (): void => {
        const families = new Set(
            [...root.querySelectorAll<HTMLInputElement>('input[data-graph-family]')]
                .filter((box) => box.checked)
                .map((box) => box.value)
        )
        const wantedFolder =
            folder === null || folder.value === '' ? undefined : folder.value.slice(1)
        visible = new Uint8Array(graph.count)
        let shown = 0
        for (let node = 0; node < graph.count; node += 1) {
            const inFolder =
                wantedFolder === undefined ||
                filterFolders[data.nodes[node * NODE_FIELDS + 3] ?? 0] === wantedFolder
            if (inFolder && families.has(familyOf(node))) {
                visible[node] = 1
                shown += 1
            }
        }
        view.setVisible(visible)
        view.fit()
        say(counted(shown))
        runSearch()
    }
    filters?.addEventListener('change', applyFilters)
    startFullScreen(root, root.querySelector('[data-graph-fullscreen]'))
    // The panel of the filters is the legend: open from the first view on a
    // wide screen, beside the picture, where it stays until its button closes
    // it (Escape leaves a full screen there). On a smaller screen, where it
    // covers the picture, it closes on Escape and on a press outside it, as a sheet.
    if (filters instanceof HTMLDetailsElement) {
        const wide = matchMedia(WIDE)
        if (wide.matches) filters.open = true
        // The full screen knows the legend from a panel over the picture.
        const mark = (): void => {
            filters.toggleAttribute('data-graph-legend', wide.matches)
        }
        mark()
        wide.addEventListener('change', mark)
        const summary = filters.querySelector('summary')
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || !filters.open || wide.matches) return
            event.preventDefault()
            filters.open = false
            summary?.focus({ preventScroll: true })
        })
        document.addEventListener('pointerdown', (event) => {
            if (
                filters.open &&
                !wide.matches &&
                !(event.target instanceof Node && filters.contains(event.target))
            ) {
                filters.open = false
            }
        })
    }

    // The search: the answers are buttons; a pick selects the node, centers it and gives the focus to its card.
    const field = root.querySelector<HTMLInputElement>('[data-graph-search]')
    const list = root.querySelector<HTMLOListElement>('[data-graph-results]')
    const words = data.titles.map((title) => foldedWords(title))
    // A pick from a search answer gives the focus to the card and, when it
    // closes, back to the search field; a pick from the address (`?note=`)
    // keeps the focus where it is and gives it to the canvas: a phone would
    // open its keyboard for the field.
    const pick = (node: number, fromSearch = true): void => {
        view.select(node, true)
        if (card !== null) {
            showCard(card, cardOf(node), fromSearch, fromSearch ? (field ?? canvas) : canvas)
        }
        if (list !== null) list.hidden = true
        view.preview(undefined)
    }
    const runSearch = (): void => {
        if (field === null || list === null) return
        const found = answersOf(field.value, words, visible)
        view.light(found)
        list.replaceChildren(
            ...found.slice(0, ANSWERS).map((node) => {
                const item = document.createElement('li')
                const button = document.createElement('button')
                button.type = 'button'
                button.className = 'graph-answer'
                button.textContent = data.titles[node] ?? ''
                button.addEventListener('click', () => {
                    pick(node)
                })
                const preview = (on: boolean): void => {
                    view.preview(on ? node : undefined)
                }
                button.addEventListener('focus', () => {
                    preview(true)
                })
                button.addEventListener('blur', () => {
                    preview(false)
                })
                // A screen with no hover gets no such listener (the mobile rules, R95).
                if (matchMedia('(any-hover: hover)').matches) {
                    button.addEventListener('pointerenter', (event) => {
                        if (event.pointerType !== 'touch') preview(true)
                    })
                    button.addEventListener('pointerleave', (event) => {
                        if (event.pointerType !== 'touch') preview(false)
                    })
                }
                item.append(button)
                return item
            })
        )
        list.hidden = found.length === 0
        view.preview(undefined)
        if (field.value.trim() !== '') {
            say(
                found.length === 0
                    ? 'No note of the graph has this title.'
                    : found.length === 200
                      ? '200 or more notes match.'
                      : `${countOf(found.length, 'note', 'notes')} ${found.length === 1 ? 'matches' : 'match'}.`
            )
        }
    }
    field?.addEventListener('input', runSearch)
    field?.form?.addEventListener('submit', (event) => {
        event.preventDefault()
        const first =
            field.value.trim() === '' ? undefined : answersOf(field.value, words, visible)[0]
        if (first !== undefined) pick(first)
    })

    root.querySelector('[data-graph-reset]')?.addEventListener('click', () => {
        for (const box of root.querySelectorAll<HTMLInputElement>('input[data-graph-family]')) {
            box.checked = true
        }
        if (folder !== null) folder.value = ''
        if (field !== null) field.value = ''
        applyFilters()
        view.select(undefined)
        view.fit()
    })

    // A note in the address (`?note=/Compost`): the graph opens on it.
    const wanted = new URL(document.location.href).searchParams.get('note')
    const start = wanted === null ? -1 : paths.indexOf(wanted)
    if (start >= 0) pick(start, false)
}
