// The keys of a board (issue 167, D28): one rule for the script of the page,
// which keeps a key while the module loads, and for the module. A key with
// Ctrl, Meta or Alt is the browser's (its zoom, the history): the board
// never takes it.

/** The keys that a board with the focus takes. */
const BOARD_KEYS: ReadonlySet<string> = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    '+',
    '=',
    '-',
    '0',
    'Enter',
    'Escape'
])

/** True when a key press is for the board: a key that it uses, on the picture or on a card (issue 168), with no Ctrl, Meta or Alt. */
export function isBoardKey(event: KeyboardEvent, picture: Element): boolean {
    return (
        (event.target === picture ||
            (event.target as Element | null)?.hasAttribute('data-cv-card') === true) &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        BOARD_KEYS.has(event.key)
    )
}

/**
 * The card of a board that the address of the page names (issue 177, point 14
 * of "The build" of the canonical form): the card whose address
 * (`data-cv-card`, the id of its item of the list) is the fragment, compared
 * as it is. A fragment that names no card, a withheld card or a card that
 * left the canvas gives none, so the board shows whole. Nothing of the
 * fragment is written anywhere.
 */
export function namedCard(picture: Element, hash: string): Element | undefined {
    return [...picture.querySelectorAll('[data-cv-card]')].find(
        (card) => `#${card.getAttribute('data-cv-card') ?? ''}` === hash
    )
}
