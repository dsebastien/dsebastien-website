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
// - A pointer over a card lights it while it stays there, and only while the
//   screen has a hover: the listeners follow the change of the media, so a
//   screen with none has no hover listener (R95).
//
// The selected card, its edges and the cards that they reach keep their
// colors; the rest is dimmed with paint that makes no layer (the rule of
// WebKit, point 9): no opacity and no filter on a card or in its HTML. The
// line of a dimmed card (the `rect` that is a child of the card, drawn over
// its `foreignObject`) is a veil over the text of the card: the fill of the
// page (`var(--color-background)`, so a change of the mode or of the design
// repaints it with no script) with an opacity of its fill, and a faint
// stroke. The line takes no pointer, so a click or a tap reaches the text
// under the veil (a link of a dimmed card opens). A dimmed edge gets a faint
// stroke and fill. No label is dimmed: the titles from far (drawn over the
// line), the labels of the edges and of the groups, and the chip of a
// withheld card stay as they are, and so do the frames of the groups. An
// edge names its two ends by their numbers among the cards of the board
// (`data-cv-ends`, `-1` for an end that is no card): nothing of a withheld
// card.
//
// The picture of a canvas (point 12) is the canvas, not a state of the page:
// while one is made, the script of the page marks the board (`data-cv-plain`)
// and says so (`cv-plain`), and the board shows with no selection and no lit
// card under a pointer. The selection shows again after it.

/** The opacity of a dimmed line or edge, and of the veil over the text of a dimmed card. */
const FAINT = '.2'
const VEIL = '.8'

const CARD = '[data-cv-card]'

/**
 * Lights `card` with its edges and its neighbors in `picture`, and dims the
 * rest; with no card, the whole board shows as it is.
 */
function light(picture: Element, selected: Element | null): void {
    const card = picture.hasAttribute('data-cv-plain') ? null : selected
    const cards = [...picture.querySelectorAll(CARD)]
    const near = new Set([card])
    for (const edge of picture.querySelectorAll('[data-cv-ends]')) {
        const ends = (edge.getAttribute('data-cv-ends') ?? '')
            .split(' ')
            .map((at) => cards[Number(at)])
        const on = card === null || ends.includes(card)
        if (on) for (const end of ends) near.add(end ?? null)
        // The group of the edge holds its line and its arrows.
        for (const name of ['stroke-opacity', 'fill-opacity']) {
            edge.parentElement?.setAttribute(name, on ? '1' : FAINT)
        }
    }
    for (const one of cards) {
        const dim = !near.has(one) && card !== null
        const line = one.querySelector<SVGElement>(':scope > rect')
        line?.style.setProperty('fill', dim ? 'var(--color-background)' : '')
        line?.setAttribute('fill-opacity', VEIL)
        line?.setAttribute('pointer-events', 'none')
        line?.setAttribute('stroke-opacity', dim ? FAINT : '1')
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
    // A pointer over a card, only while the screen has a hover (R95): a mouse can come and go.
    const over = (event: Event): void => {
        light(picture, (event.target as Element).closest(CARD) ?? selected)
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
    if (hover.matches) follow()
}
