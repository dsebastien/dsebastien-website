// The lit neighborhood of a card (issue 176, D30 (a), by the rule of the
// graphs R122; point 13 of "The build" of the canonical form). The module of
// the board (`board.ts`) imports this one when it starts, after the page
// shows, so its bytes are apart from the budget of the board.
//
// - The focus on a card selects it, and so does a click on it (a click on a
//   card also flies to it, `board.ts`). Escape, when the board takes it to
//   show the whole canvas, takes the selection away too; `0` keeps it. In the
//   full screen, Escape is for the full screen only.
// - A pointer over a card lights it while it stays there, and only on a
//   screen with a hover: a screen with none gets no hover listener (R95).
//
// The selected card, its edges and the cards that they reach keep their
// colors; the rest is dimmed with paint that makes no layer (the rule of
// WebKit, point 9): no opacity and no filter on a card or in its HTML. The
// line of a dimmed card (the `rect` that is a child of the card, drawn over
// its `foreignObject`) gets the fill of the page with an opacity of its fill,
// a veil over the text of the card, and a faint stroke; a dimmed edge gets a
// faint stroke and fill. No label is dimmed: the titles from far (drawn over
// the line), the labels of the edges and of the groups, and the chip of a
// withheld card stay as they are, and so do the frames of the groups. An
// edge names its two ends by their numbers among the cards of the board
// (`data-cv-ends`, `-1` for an end that is no card): nothing of a withheld
// card.

/** The opacity of a dimmed line or edge, and of the veil over the text of a dimmed card. */
const FAINT = '.2'
const VEIL = '.8'

const CARD = '[data-cv-card]'

/**
 * Lights `card` with its edges and its neighbors in `picture`, and dims the
 * rest; with no card, the whole board shows as it is.
 */
function light(window: Window, picture: Element, card: Element | null): void {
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
    const page = window.getComputedStyle(picture.ownerDocument.documentElement).backgroundColor
    for (const one of cards) {
        const dim = !near.has(one) && card !== null
        const line = one.querySelector(':scope > rect')
        line?.setAttribute('fill', dim ? page : 'none')
        line?.setAttribute('fill-opacity', VEIL)
        line?.setAttribute('stroke-opacity', dim ? FAINT : '1')
    }
}

/** Starts the selection of the cards of a board (`[data-cv-picture]`). */
export function startLight(picture: Element): void {
    const window = picture.ownerDocument.defaultView
    if (window === null) return
    let selected: Element | null = null
    const select = (card: Element | null): void => {
        selected = card
        light(window, picture, card)
    }
    picture.addEventListener('focusin', (event) => {
        const target = event.target as Element
        if (target.matches(CARD)) select(target)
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
    const focused = picture.ownerDocument.activeElement
    if (focused?.matches(CARD) === true && picture.contains(focused)) select(focused)
    if (window.matchMedia('(any-hover: hover)').matches) {
        picture.addEventListener('pointerover', (event) => {
            light(window, picture, (event.target as Element).closest(CARD) ?? selected)
        })
        picture.addEventListener('pointerleave', () => {
            light(window, picture, selected)
        })
    }
}
