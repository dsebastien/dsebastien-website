import { PIN_ATTRIBUTE, WIDE_WIDTH, WIDTH_DEFAULT, WIDTH_KEY, WIDTH_MAX, WIDTH_MIN } from './pin.ts'

// The handle that resizes the pinned drawer of the folders (issue 292, R186): a window splitter
// (the WAI-ARIA pattern) on the right edge of the drawer. A drag with a mouse, a pen or a finger
// changes the width; the arrow keys change it by 1 rem, Home and End go to the minimum and to the
// maximum, and Enter and a double click give the default back. The width comes from the free
// space of the screen only (`widthLimits()`, repeated in `components.css`), so the text column
// never shrinks. The chosen width is a whole number of rem, kept on the device (`WIDTH_KEY`), and
// the page holds it as the value of `PIN_ATTRIBUTE`, which the head sets before the first paint
// (`pinnedHeadScript`): the style sheet turns it into the width that the reserved place, the
// drawer and the rails read, so nothing moves at load. The drawer shows the handle when it is
// pinned only (`drawer.ts`).

/** The smallest and the largest width of the pinned drawer, in rem. */
export interface WidthLimits {
    readonly min: number
    readonly max: number
}

/**
 * The limits of the width of the pinned drawer on a screen of this width, in rem: from the wide
 * width the drawer can only get narrower, and each rem of screen past it is a rem more for the
 * drawer, up to `WIDTH_MAX`.
 */
export function widthLimits(screen: number): WidthLimits {
    const room = Math.min(WIDTH_MAX, WIDTH_DEFAULT + screen - WIDE_WIDTH)
    return { min: WIDTH_MIN, max: Math.max(WIDTH_MIN, room) }
}

/** What the handle measures of the page, in CSS pixels. */
export interface ResizeMeasure {
    /** The width of the screen, as `100vw`. */
    readonly screen: number
    /** The size of a rem. */
    readonly rem: number
}

/** What the drawer gives the handle. */
export interface ResizeOptions {
    /** The storage of the device, or null when it cannot be used. */
    readonly storage: () => Storage | null
    /** Measures the page; the browser by default. */
    readonly measure?: () => ResizeMeasure
}

/** The handle of the pinned drawer. */
export interface ResizeHandle {
    readonly element: HTMLElement
    /** Shows the width again for this screen: at its showing, and when the window resizes. */
    update(): void
}

/** The step of an arrow key and of a drag, in rem: the style sheet has a rule for each. */
const STEP = 1

/** A width for the attributes of the splitter: two decimals at most. */
function shortened(width: number): string {
    return String(Math.round(width * 100) / 100)
}

/**
 * The stored width, when it is a width that a reader can choose: the text of a rule of the style
 * sheet, as the head copies the text itself ('032' is no rule, so the page has the default).
 */
function storedWidth(text: string | null): number | undefined {
    if (text === null || String(Number(text)) !== text) return undefined
    const width = Number(text)
    return Number.isInteger(width) && width >= WIDTH_MIN && width <= WIDTH_MAX ? width : undefined
}

/** Makes the handle that resizes the pinned drawer of this page. */
export function createResizeHandle(document: Document, options: ResizeOptions): ResizeHandle {
    const root = document.documentElement
    const view = document.defaultView
    const measure =
        options.measure ??
        ((): ResizeMeasure => ({
            screen: view?.innerWidth ?? 0,
            rem: Number.parseFloat(view?.getComputedStyle(root).fontSize ?? '') || 16
        }))
    const element = document.createElement('div')
    element.className = 'folders-resize'
    element.setAttribute('role', 'separator')
    element.setAttribute('aria-orientation', 'vertical')
    element.setAttribute('aria-label', 'Resize the folders')
    element.title = 'Drag to resize the folders; double-click for the default width'
    element.tabIndex = 0

    /** The width that the reader chose: undefined is the default. It holds for the page. */
    let chosen: number | undefined
    try {
        chosen = storedWidth(options.storage()?.getItem(WIDTH_KEY) ?? null)
    } catch {
        chosen = undefined
    }

    const limits = (): WidthLimits => {
        const { screen, rem } = measure()
        return widthLimits(screen / rem)
    }
    /** The width that shows: the choice, clamped to the free space of this screen, as the CSS does. */
    const shown = (): number => {
        const { min, max } = limits()
        return Math.min(max, Math.max(min, chosen ?? WIDTH_DEFAULT))
    }

    /** Gives a pinned page the chosen width, and the splitter the width that shows. */
    const update = (): void => {
        if (root.hasAttribute(PIN_ATTRIBUTE)) {
            root.setAttribute(PIN_ATTRIBUTE, chosen === undefined ? '' : String(chosen))
        }
        const { min, max } = limits()
        element.setAttribute('aria-valuemin', shortened(min))
        element.setAttribute('aria-valuemax', shortened(max))
        element.setAttribute('aria-valuenow', shortened(shown()))
    }

    const save = (): void => {
        try {
            if (chosen === undefined) options.storage()?.removeItem(WIDTH_KEY)
            else options.storage()?.setItem(WIDTH_KEY, String(chosen))
        } catch {
            // The width cannot be kept: it holds for this page.
        }
    }

    /**
     * Chooses a width: whole rem, within the limits of this screen. A maximum that is not a
     * whole rem is reached with the next whole rem, which the style sheet clamps to it.
     */
    const choose = (width: number, keep: boolean): void => {
        const { min, max } = limits()
        chosen = Math.min(Math.ceil(max), Math.max(min, Math.round(width)))
        update()
        if (keep) save()
    }

    const reset = (): void => {
        chosen = undefined
        update()
        save()
    }

    /** The width that a key of the splitter gives, or 'default'; undefined for another key. */
    const widthOfKey = (name: string): number | 'default' | undefined => {
        const { min, max } = limits()
        const keys: Record<string, number | 'default'> = {
            ArrowLeft: Math.ceil(shown()) - STEP,
            ArrowRight: Math.floor(shown()) + STEP,
            Home: min,
            End: Math.ceil(max),
            Enter: 'default'
        }
        return keys[name]
    }
    element.addEventListener('keydown', (event) => {
        // A key with a modifier is the browser's (Alt+Left is Back).
        if (event.altKey || event.ctrlKey || event.metaKey) return
        const width = widthOfKey(event.key)
        if (width === undefined) return
        event.preventDefault()
        if (width === 'default') reset()
        else choose(width, true)
    })
    element.addEventListener('dblclick', reset)

    /** The drag that runs: its pointer, where it started and the width at its start. */
    let drag: { readonly pointer: number; readonly x: number; readonly width: number } | undefined
    element.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || drag !== undefined) return
        // No text selection and no mouse events follow.
        event.preventDefault()
        drag = { pointer: event.pointerId, x: event.clientX, width: shown() }
        element.setPointerCapture(event.pointerId)
        element.setAttribute('data-dragging', '')
    })
    element.addEventListener('pointermove', (event) => {
        if (drag?.pointer !== event.pointerId) return
        const width = drag.width + (event.clientX - drag.x) / measure().rem
        if (Math.round(width) !== chosen) choose(width, false)
    })
    const end = (event: PointerEvent): void => {
        if (drag?.pointer !== event.pointerId) return
        drag = undefined
        element.removeAttribute('data-dragging')
        if (element.hasPointerCapture(event.pointerId)) {
            element.releasePointerCapture(event.pointerId)
        }
        save()
    }
    element.addEventListener('pointerup', end)
    element.addEventListener('pointercancel', end)
    // A capture that the browser takes away ends the drag too, so no drag is left running.
    element.addEventListener('lostpointercapture', end)

    return { element, update }
}
