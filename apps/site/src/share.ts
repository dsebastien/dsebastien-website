// The share button of a note page (issue 187), as on the articles of the main
// site: X, LinkedIn, Bluesky and Facebook, each a plain link to the share
// address of its network, which opens in a new tab. The page loads nothing of
// those networks: no script, no image, no request before a click.
//
// The links are in a menu that the Share button of the note header opens
// (`components/NoteShare.astro`), with a "Copy link". On a device that has the
// share sheet of its system (`navigator.share`: a phone, Android and iOS, and
// some desktops), the part `share` of the shared script makes the button open
// that sheet instead of the menu. The same part runs the menus of the header
// (the Share menu and the More sheet of a phone).

/** A network of the share menu. */
export interface ShareTarget {
    /** The name of the network, for the name of its link. */
    readonly name: string
    /** The share address of the network for a page. */
    readonly href: string
}

/**
 * The share links of a page, in the order of the main site.
 *
 * @param url the absolute address of the page
 * @param title the title of the page
 */
export function shareTargets(url: string, title: string): ShareTarget[] {
    const page = encodeURIComponent(url)
    const text = encodeURIComponent(title)
    return [
        { name: 'X', href: `https://x.com/intent/tweet?text=${text}&url=${page}` },
        {
            name: 'LinkedIn',
            href: `https://www.linkedin.com/shareArticle?mini=true&url=${page}&title=${text}`
        },
        { name: 'Bluesky', href: `https://bsky.app/intent/compose?text=${text}%20${page}` },
        { name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${page}` }
    ]
}

/**
 * The part `share` of the shared script, the only code that reads
 * `navigator.share`. A menu (`data-menu`, a popover) opens under its button
 * (`popovertarget`), which says `aria-expanded`; the browser closes it with
 * Escape and gives the focus back to the button. A click on a link of a menu
 * closes it; an item with `data-proxy` also clicks the control that its
 * selector names (the More sheet of a phone). A scroll moves an open menu
 * with its button; a resize closes it. `data-copy` copies its address and says
 * so in its label. No comment goes inside the string: the shared file is not
 * minified, and its bytes count in its budget (R141).
 */
export const shareScript = `{
    const menus = [...document.querySelectorAll('[data-menu]')]
    const place = (menu, button) => {
        const box = button.getBoundingClientRect()
        menu.style.setProperty('--menu-top', box.bottom + 6 + 'px')
        menu.style.setProperty('--menu-right', Math.max(8, innerWidth - box.right) + 'px')
    }
    for (const menu of menus) {
        const button = document.querySelector('[popovertarget="' + menu.id + '"]')
        menu.addEventListener('beforetoggle', (event) => {
            if (event.newState === 'open') place(menu, button)
            button.setAttribute('aria-expanded', String(event.newState === 'open'))
        })
        menu.addEventListener('click', (event) => {
            const item = event.target.closest('[data-proxy], a[href]')
            if (!item) return
            menu.hidePopover()
            if (item.dataset.proxy) document.querySelector(item.dataset.proxy)?.click()
        })
    }
    addEventListener('scroll', () => {
        for (const menu of menus) {
            if (menu.matches(':popover-open')) place(menu, document.querySelector('[popovertarget="' + menu.id + '"]'))
        }
    }, { passive: true })
    addEventListener('resize', () => {
        for (const menu of menus) if (menu.matches(':popover-open')) menu.hidePopover()
    })
    const share = document.querySelector('[data-share]')
    if (share && navigator.share) {
        share.addEventListener('click', (event) => {
            event.preventDefault()
            navigator.share({ title: share.dataset.title, url: share.dataset.url }).catch(() => {})
        })
    }
    for (const copy of document.querySelectorAll('[data-copy]')) {
        const label = copy.querySelector('[data-copy-label]')
        copy.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(copy.dataset.url)
                label.textContent = 'Link copied'
            } catch {
                label.textContent = 'Copy the link from the address bar'
            }
            setTimeout(() => {
                label.textContent = 'Copy link'
                copy.closest('[popover]').hidePopover()
            }, 1200)
        })
    }
}`
