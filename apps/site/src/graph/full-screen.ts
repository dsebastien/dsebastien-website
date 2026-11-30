// The full screen of a graph (issue 150, R122): the global graph and the
// local graph of a note both have a button that shows the picture with its
// controls on the whole screen. The Fullscreen API does it where the browser
// has it for an element; where it does not (an iPhone) or refuses, the
// element covers the window instead (`data-graph-maximized`, a rule of
// `components.css`), and Escape leaves it, as it leaves a real full screen.
// While it covers the window, the rest of the page is inert, so the focus
// cannot go under it (WCAG 2.4.7); the reader mode, which hides the local
// graph, leaves it.
// The button is a toggle with one name (`aria-pressed`).

/** The attribute of an element that covers the window in place of a full screen. */
export const MAXIMIZED = 'data-graph-maximized'

/** The full screen of one element. */
export interface FullScreen {
    /** True while the element is full screen or covers the window. */
    readonly active: boolean
    toggle(): void
    leave(): void
}

/**
 * Starts the full screen of an element with its button. `onChange` runs after
 * each change (the canvas measures itself: it observes its size).
 */
export function startFullScreen(
    target: HTMLElement,
    button: HTMLElement | null,
    onChange: (active: boolean) => void = () => undefined
): FullScreen {
    const document = target.ownerDocument
    const root = document.documentElement
    const native = (): boolean => document.fullscreenElement === target
    const maximized = (): boolean => target.hasAttribute(MAXIMIZED)
    const show = (): void => {
        const active = native() || maximized()
        button?.setAttribute('aria-pressed', String(active))
        onChange(active)
    }
    const inert: Element[] = []
    const maximize = (on: boolean): void => {
        if (on) {
            target.setAttribute(MAXIMIZED, '')
            root.setAttribute(MAXIMIZED, '')
            // Every element beside the way from the body to the target, but a dialog (the palette).
            for (let own: Element = target; own.parentElement !== null && own !== document.body;) {
                const parent: Element = own.parentElement
                for (const other of parent.children) {
                    if (other === own || other.matches('dialog') || other.hasAttribute('inert'))
                        continue
                    other.setAttribute('inert', '')
                    inert.push(other)
                }
                own = parent
            }
        } else {
            target.removeAttribute(MAXIMIZED)
            root.removeAttribute(MAXIMIZED)
            for (const other of inert.splice(0)) other.removeAttribute('inert')
        }
        show()
    }
    const enter = (): void => {
        if (typeof target.requestFullscreen === 'function' && document.fullscreenEnabled) {
            target.requestFullscreen().catch(() => {
                maximize(true)
            })
        } else {
            maximize(true)
        }
    }
    const leave = (): void => {
        if (native()) {
            void document.exitFullscreen().catch(() => undefined)
        } else if (maximized()) {
            maximize(false)
        }
    }
    const screen: FullScreen = {
        get active() {
            return native() || maximized()
        },
        toggle: () => {
            if (screen.active) leave()
            else enter()
        },
        leave
    }
    button?.addEventListener('click', () => {
        screen.toggle()
    })
    document.addEventListener('fullscreenchange', show)
    // Escape leaves the cover of the window before anything else of the page
    // sees it (a sheet would close too), but a panel or a dialog over it first;
    // the legend beside the picture of a wide screen (`data-graph-legend`) is no such panel.
    document.defaultView?.addEventListener(
        'keydown',
        (event) => {
            if (event.key !== 'Escape' || !maximized()) return
            if (
                document.querySelector(
                    'dialog[open], details[data-graph-filters][open]:not([data-graph-legend])'
                )
            )
                return
            event.preventDefault()
            event.stopPropagation()
            maximize(false)
        },
        { capture: true }
    )
    const window = document.defaultView
    if (window !== null) {
        new window.MutationObserver(() => {
            if (root.dataset['reader'] === 'on') leave()
        }).observe(root, { attributeFilter: ['data-reader'] })
    }
    show()
    return screen
}
