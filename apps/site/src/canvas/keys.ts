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
