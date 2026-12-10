// The breadcrumb of every page (NAV-08, decision R16, issue 204). It follows
// the note type: Home, the type hub of the note (with the title of that hub
// page), then the note; a note with no type gets Home, then the note. Folder
// notes are normal notes, and the names of vault folders are never in it. A
// generated page gets Home, then the page; a type hub, a tag page and a recent
// list get Home, their parent, then the page (issue 236). The page shows the
// trail, and the same items are its `BreadcrumbList` data, with absolute links.

/** One item of a trail. */
export interface Crumb {
    readonly name: string
    /** The path of the page. A page with no address of its own (the "not found" page) has none. */
    readonly path?: string
}

/** The first item of every trail. */
const HOME: Crumb = { name: 'Home', path: '/' }

/** The trail of a note: Home, its type hub when it has a type, then the note. */
export function noteTrail(note: Crumb, hub?: Crumb): Crumb[] {
    return hub === undefined ? [HOME, note] : [HOME, hub, note]
}

/**
 * The trail of a generated page: Home, then the page; for a type hub, a tag
 * page or a recent list, Home, its parent, then the page; for a canvas, Home,
 * the type index, the hub of the canvases, then the canvas (issue 236).
 */
export function pageTrail(page: Crumb, parents?: Crumb | readonly Crumb[]): Crumb[] {
    const above = parents === undefined ? [] : 'name' in parents ? [parents] : parents
    return [HOME, ...above, page]
}

/**
 * The `BreadcrumbList` data of a trail, as the text of a script element of
 * the type `application/ld+json`: a `<` is escaped, so a title cannot close
 * the element. `undefined` when an item has no path: a page with no address
 * of its own has no data.
 */
export function breadcrumbData(trail: readonly Crumb[], origin: string): string | undefined {
    const items = []
    for (const [index, crumb] of trail.entries()) {
        if (crumb.path === undefined) {
            return undefined
        }
        items.push({
            '@type': 'ListItem',
            'position': index + 1,
            'name': crumb.name,
            'item': new URL(crumb.path, origin).href
        })
    }
    return JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        'itemListElement': items
    }).replaceAll('<', '\\u003c')
}
