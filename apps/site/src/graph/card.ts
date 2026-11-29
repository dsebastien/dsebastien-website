// The card of a node of a graph (issue 52, R115): what a tap or a click on a
// node shows, on a phone as on a desktop, in place of a hover: the title as a
// link to the note and its type badge in the color of its family (R112). The
// card is in the HTML of the page (`data-graph-card`), hidden.

/** What the card of a node shows. */
export interface CardNode {
    readonly title: string
    readonly href: string
    /** The singular label of the note type, if any. */
    readonly type?: string | undefined
    readonly family: string
}

/** The element that had the focus when each card showed: the close button gives it back. */
const openers = new WeakMap<HTMLElement, HTMLElement>()

/**
 * Shows the card of a node, or hides it. `focus` moves the focus to its link;
 * `opener` gets the focus back when the card closes (else the focused element).
 */
export function showCard(
    card: HTMLElement,
    node: CardNode | undefined,
    focus = false,
    opener?: HTMLElement
): void {
    if (node === undefined) {
        card.hidden = true
        return
    }
    const active = opener ?? card.ownerDocument.activeElement
    if (
        active instanceof HTMLElement &&
        active !== card.ownerDocument.body &&
        !card.contains(active)
    ) {
        openers.set(card, active)
    }
    const link = card.querySelector<HTMLAnchorElement>('[data-graph-card-link]')
    const badge = card.querySelector<HTMLElement>('[data-graph-card-badge]')
    if (link !== null) {
        link.href = node.href
        link.textContent = node.title
    }
    if (badge !== null) {
        badge.textContent = node.type ?? ''
        badge.hidden = node.type === undefined
        badge.dataset['typeFamily'] = node.family
    }
    card.hidden = false
    if (focus) link?.focus({ preventScroll: true })
}

/**
 * Starts the close button of a card. The focus goes back to the element that
 * had it when the card showed (the search field, the canvas), else to
 * `fallback` (the canvas of the global graph, the summary of a local graph).
 */
export function startCard(card: HTMLElement, onClose: () => void, fallback: HTMLElement): void {
    card.querySelector('[data-graph-card-close]')?.addEventListener('click', () => {
        card.hidden = true
        onClose()
        const opener = openers.get(card)
        const target =
            opener?.isConnected === true && opener.offsetParent !== null ? opener : fallback
        target.focus({ preventScroll: true })
    })
}
