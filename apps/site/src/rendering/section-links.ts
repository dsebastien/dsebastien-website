import type { Element, ElementContent, RootContent } from 'hast'

// The section links of a note page (issue 221), as on the articles of the
// main site: each heading of the note itself (a heading of an embed, of a
// quote or of a callout is inside another element, as for the outline) ends
// with a small link icon, a plain link to its own id. With no script it is a
// link that puts the address of the section into the address bar. With the
// shared script (`sectionLinkScript`, the part `section-links`), a click also
// copies that address, without its query, and a quiet line says so.
//
// The icon sticks to the last word of the heading, so it never wraps onto a
// line of its own. It adds no text: the outline, the description, the search
// and an old hash read the heading as before.

/** The class of a section link: the style sheet and the shared script read it. */
export const SECTION_LINK_CLASS = 'section-link'

/** The class of the last word of a heading with its section link, which never wraps. */
export const SECTION_LINK_END_CLASS = 'section-link-end'

/** The link icon, drawn with lines. */
function icon(): Element {
    const path = (d: string): Element => ({
        type: 'element',
        tagName: 'path',
        properties: { d },
        children: []
    })
    return {
        type: 'element',
        tagName: 'svg',
        properties: {
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '2',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            ariaHidden: 'true',
            focusable: 'false'
        },
        children: [
            path('M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'),
            path('M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71')
        ]
    }
}

/**
 * Gives each heading with an id among these nodes its section link.
 *
 * @param nodes the top nodes of the body of a note page
 * @param textOf the text of a heading, for the name of its link
 * @returns true when a heading got a link: the page then has the script of the copy
 */
export function addSectionLinks(
    nodes: readonly RootContent[],
    textOf: (heading: Element) => string
): boolean {
    let added = false
    for (const node of nodes) {
        if (node.type !== 'element' || !/^h[1-6]$/u.test(node.tagName)) continue
        const id = node.properties['id']
        if (typeof id !== 'string') continue
        const link: Element = {
            type: 'element',
            tagName: 'a',
            properties: {
                className: [SECTION_LINK_CLASS],
                href: `#${encodeURIComponent(id)}`,
                ariaLabel: `Link to the section ${textOf(node)}`
            },
            children: [icon()]
        }
        added = true
        const last = node.children.at(-1)
        const word = last?.type === 'text' ? /\S+\s*$/u.exec(last.value) : null
        if (last?.type !== 'text' || word === null) {
            node.children.push(link)
            continue
        }
        last.value = last.value.slice(0, word.index)
        const end: ElementContent = {
            type: 'element',
            tagName: 'span',
            properties: { className: [SECTION_LINK_END_CLASS] },
            children: [{ type: 'text', value: word[0].trimEnd() }, link]
        }
        if (last.value === '') node.children.splice(-1, 1, end)
        else node.children.push(end)
    }
    return added
}

/**
 * The part `section-links` of the shared script: a click on a section link
 * copies the address of the section (with no query: a shared link carries no
 * parameter of the page that it came from), and the line `data-copied` of
 * the page says so for two seconds. The link still goes to its section. With
 * no clipboard (a page that is not secure), the link only goes there.
 */
export const sectionLinkScript = `{
    const line = document.querySelector('[data-copied]')
    let timer
    document.querySelector('[data-note-body]').addEventListener('click', (event) => {
        const link = event.target.closest('.${SECTION_LINK_CLASS}')
        if (link && navigator.clipboard)
            navigator.clipboard
                .writeText(location.origin + location.pathname + link.hash)
                .then(() => 'Link copied', () => 'Copy the link from the address bar')
                .then((text) => {
                    line.textContent = text
                    clearTimeout(timer)
                    timer = setTimeout(() => (line.textContent = ''), 2000)
                })
    })
}`
