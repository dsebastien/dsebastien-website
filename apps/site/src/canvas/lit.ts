// The lit neighborhood of a card (issue 176, D30 (a), by the rule of the
// graphs R122; point 13 of "The build" of the canonical form). A part of the
// module of the board (`board.ts` imports it), inside the budget of the board
// (R134): no second module and no request of its own.
//
// - The focus on a card or in it (a link of its text) selects the card, so the
//   element with the focus is never under a veil, and so does a click on it (a
//   click on a card also flies to it, `board.ts`). Escape, when the board
//   takes it to show the whole canvas, takes the selection away too; `0` keeps
//   it. In the full screen, Escape is for the full screen only.
// - A pointer over a card or a group lights it while it stays there, and only while the
//   screen has a hover: the listeners follow the change of the media, so a
//   screen with none has no hover listener (R95).
//
// The lit part, its edges and what they reach keep their colors. A card also
// has the edges of the groups that hold it, and a group those of what it holds;
// a group at the other end of an edge is lit with what it holds. A card that
// connects to nothing changes nothing. All the rest (issue 306: the titles, the
// groups with their names, the labels and the chips too) is dimmed with paint that makes no layer (the rule of
// WebKit, point 9): no opacity and no filter on a card or in its HTML. The
// line of a dimmed card (the `rect` that is a child of the card, drawn over
// its `foreignObject`) is a veil over the text of the card: the fill of the
// page (`var(--color-background)`, so a change of the mode or of the design
// repaints it with no script) with an opacity of its fill, and a faint
// stroke. The line takes no pointer, so a click or a tap reaches the text
// under the veil (a link of a dimmed card opens). Each other dimmed part gets
// a faint stroke and fill. An edge names its two ends (`data-cv-ends`) and a
// group what it holds (`data-cv-group`) by their numbers among the groups, the
// cards and the chips of the board.
//
// The picture of a canvas (point 12) is the canvas, not a state of the page:
// while one is made, the script of the page marks the board (`data-cv-plain`)
// and says so (`cv-plain`), and the board shows with no selection and no lit
// card under a pointer. The selection shows again after it.

/** The opacity of a dimmed part, and of the veil over the text of a dimmed card. */
const FAINT = '.2'
const VEIL = '.8'

const CARD = '[data-cv-card]'
const GROUP = '[data-cv-group]'

/**
 * Lights `part`, a card or a group, with what it connects to in `picture`, and
 * dims the rest; with no part, or a card that connects to nothing, the whole
 * board shows as it is.
 */
function light(picture: Element, part: Element | null): void {
    const parts = [...picture.querySelectorAll(`${GROUP},${CARD},[data-cv-chip]`)]
    const named = (element: Element, name: string): Element[] =>
        (element.getAttribute(name)?.match(/\d+/gu) ?? []).flatMap((at) => parts[Number(at)] ?? [])
    const held = (one: Element): Element[] => named(one, 'data-cv-group')
    const near = new Set<Element>()
    const edges = [...picture.querySelectorAll('[data-cv-ends]')]
    if (part !== null && !picture.hasAttribute('data-cv-plain')) {
        // The part itself, what it holds, and the groups that hold it.
        const own = [part, ...held(part), ...parts.filter((one) => held(one).includes(part))]
        for (const edge of edges) {
            const ends = named(edge, 'data-cv-ends')
            if (!ends.some((end) => own.includes(end))) continue
            near.add(edge)
            for (const end of ends) {
                if (!own.includes(end)) for (const one of [end, ...held(end)]) near.add(one)
            }
        }
        if (near.size > 0 || part.matches(GROUP)) for (const one of own) near.add(one)
    }
    for (const one of [...edges, ...parts]) {
        const dim = near.size > 0 && !near.has(one)
        // A card has its line and its title from far; an edge, a group and a chip are one part.
        const line = one.matches(CARD) ? one.querySelector<SVGElement>(':scope > rect') : null
        // Only a part that changes is written: a board can hold thousands of cards.
        if (((line ?? one).getAttribute('stroke-opacity') === FAINT) === dim) continue
        for (const piece of line ? [one.querySelector('[data-cv-far]'), line] : [one]) {
            piece?.setAttribute('stroke-opacity', dim ? FAINT : '1')
            piece?.setAttribute('fill-opacity', dim ? FAINT : '1')
        }
        line?.setAttribute('fill-opacity', VEIL)
        line?.setAttribute('pointer-events', 'none')
        line?.style.setProperty('fill', dim ? 'var(--color-background)' : '')
    }
}

/** Starts the selection of the cards of a board (`[data-cv-picture]`). */
export function startLight(picture: Element, named?: Element): void {
    const window = picture.ownerDocument.defaultView
    if (window === null) return
    let selected: Element | null = null
    let rest = 0
    const select = (card: Element | null): void => {
        selected = card
        light(picture, card)
        // The address of the page follows the selection (issue 177), with no new step of the
        // history: it names the card, or no card. It is written once the selection rests,
        // 200 ms after its last change: WebKit refuses over 100 writes in 10 seconds. A refused
        // write throws nothing into the page.
        window.clearTimeout(rest)
        rest = window.setTimeout(() => {
            const at = selected?.getAttribute('data-cv-card')
            const { history, location } = window
            try {
                history.replaceState(
                    history.state,
                    '',
                    at ? `#${at}` : location.pathname + location.search
                )
            } catch {
                // Refused (the limit of WebKit): the next change writes again.
            }
        }, 200)
    }
    picture.addEventListener('focusin', (event) => {
        const card = (event.target as Element).closest(CARD)
        if (card !== null) select(card)
    })
    picture.addEventListener('click', (event) => {
        const target = event.target as Element
        const card = target.closest(CARD)
        if (card !== null && target.closest('a,button,input,select,audio,video') === null) {
            select(card)
        }
    })
    // After the board: it marks the Escape that shows the whole canvas, not the one of the full screen.
    picture.addEventListener('keydown', (event) => {
        if ((event as KeyboardEvent).key === 'Escape' && event.defaultPrevented) select(null)
    })
    // A card that took the focus while this module loaded (the click that started the board).
    // Else the card that the address names (issue 177).
    const focused = picture.ownerDocument.activeElement
    const card =
        (focused !== null && picture.contains(focused) ? focused.closest(CARD) : null) ?? named
    if (card) select(card)
    // A pointer over a card or a group, only while the screen has a hover (R95): a mouse can come and go.
    const over = (event: Event): void => {
        light(picture, (event.target as Element).closest(`${CARD},${GROUP}`) ?? selected)
    }
    const leave = (): void => {
        light(picture, selected)
    }
    // A picture of the canvas starts or ends.
    picture.addEventListener('cv-plain', leave)
    const hover = window.matchMedia('(any-hover: hover)')
    const follow = (): void => {
        const way = hover.matches ? 'addEventListener' : 'removeEventListener'
        picture[way]('pointerover', over)
        picture[way]('pointerleave', leave)
        leave()
    }
    hover.addEventListener('change', follow)
    if (hover.matches) {
        follow()
        // The pointer that started the board is on its part already, so no event follows (issue 306).
        if (!card) light(picture, picture.querySelector(`${CARD}:hover,${GROUP}:hover`))
    }
}
