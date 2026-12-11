// The sheets of a note page are on in a phone (issue 141, R111, issue 187): the
// buttons that open them are items of the More sheet, which has no box while it
// is closed, so the More button is the sign that the page shows its sheets:
// the style sheet shows it below the small breakpoint only.

/** True when the page shows the properties, the outline and the graph as sheets. */
export function phoneSheets(document: Document): boolean {
    return (document.querySelector<HTMLElement>('[data-more]')?.offsetWidth ?? 0) > 0
}
