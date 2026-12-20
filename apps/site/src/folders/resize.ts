import {
    WIDE_WIDTH,
    WIDTH_DEFAULT,
    WIDTH_KEY,
    WIDTH_MAX,
    WIDTH_MIN,
    WIDTH_PROPERTY
} from './pin.ts'

// The handle that resizes the pinned drawer of the folders (issue 292, R186): a window splitter
// (the WAI-ARIA pattern) on the right edge of the drawer. A drag with a mouse, a pen or a finger
// changes the width; the arrow keys change it by 1 rem, Home and End go to the minimum and to the
// maximum, and Enter and a double click give the default back. The width comes from the free
// space of the screen only (`widthLimits()`, repeated in `components.css`), so the text column
// never shrinks. The chosen width is kept on the device in rem (`WIDTH_KEY`), and the page holds
// it as `WIDTH_PROPERTY`, which the head sets before the first paint (`pinnedHeadScript`): the
// reserved place, the drawer and the rails read it, so nothing moves at load. The drawer shows
// the handle when it is pinned only (`drawer.ts`).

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

/** The width of the step of an arrow key, in rem. */
const STEP = 1

/** A width of rem with two decimals at most, as the storage keeps it. */
function rounded(width: number): number {
    return Math.round(width * 100) / 100
}

/** The stored width, when it is a number of rem that a pinned drawer can have. */
function storedWidth(text: string | null): number | undefined {
    if (text === null || text.trim() === '') return undefined
    const width = Number(text)
    return width >= WIDTH_MIN && width <= WIDTH_MAX ? width : undefined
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

    const limits = (): WidthLimits => widthLimits(measure().screen / measure().rem)
    /** The width that shows: the choice, clamped to the free space of this screen. */
    const shown = (): number => {
        const { min, max } = limits()
        return rounded(Math.min(max, Math.max(min, chosen ?? WIDTH_DEFAULT)))
    }

    const update = (): void => {
        const { min, max } = limits()
        element.setAttribute('aria-valuemin', String(min))
        element.setAttribute('aria-valuemax', String(rounded(max)))
        element.setAttribute('aria-valuenow', String(shown()))
    }

    /** Gives the page a width, clamped to this screen; the storage keeps it when `keep` is true. */
    const choose = (width: number, keep: boolean): void => {
        const { min, max } = limits()
        chosen = rounded(Math.min(max, Math.max(min, width)))
        root.style.setProperty(WIDTH_PROPERTY, `${String(chosen)}rem`)
        update()
        if (keep) save()
    }

    const save = (): void => {
        try {
            if (chosen === undefined) options.storage()?.removeItem(WIDTH_KEY)
            else options.storage()?.setItem(WIDTH_KEY, String(chosen))
        } catch {
            // The width cannot be kept: it holds for this page.
        }
    }

    const reset = (): void => {
        chosen = undefined
        root.style.removeProperty(WIDTH_PROPERTY)
        update()
        save()
    }

    /** The width that a key of the splitter gives, or 'default'; undefined for another key. */
    const widthOfKey = (name: string): number | 'default' | undefined => {
        const { min, max } = limits()
        const keys: Record<string, number | 'default'> = {
            ArrowLeft: shown() - STEP,
            ArrowRight: shown() + STEP,
            Home: min,
            End: max,
            Enter: 'default'
        }
        return keys[name]
    }
    element.addEventListener('keydown', (event) => {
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
        choose(drag.width + (event.clientX - drag.x) / measure().rem, false)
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
