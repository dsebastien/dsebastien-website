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

/** Shows the card of a node, or hides it. `focus` moves the focus to its link. */
export function showCard(card: HTMLElement, node: CardNode | undefined, focus = false): void {
    if (node === undefined) {
        card.hidden = true
        return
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

/** Starts the close button of a card. */
export function startCard(card: HTMLElement, onClose: () => void): void {
    card.querySelector('[data-graph-card-close]')?.addEventListener('click', () => {
        card.hidden = true
        onClose()
    })
}
