import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import { PIN_ATTRIBUTE, WIDTH_DEFAULT, WIDTH_KEY, WIDTH_MAX, WIDTH_MIN } from './pin.ts'
import { createResizeHandle, widthLimits, type ResizeHandle } from './resize.ts'

// The handle that resizes the pinned drawer of the folders (issue 292, R186): a window splitter on
// the right edge of the drawer. The width comes from the free space of the screen only, so the
// text column never shrinks; the reader's choice is kept on the device in rem. DOM tests with a
// screen that the test sets.

const DRAWER_CSS = readFileSync(
    fileURLToPath(new URL('./drawer.css', import.meta.url)),
    'utf8'
).replaceAll('\r\n', '\n')

const REM = 16

let window: Window
let document: Document
/** The width of the screen of the test, in rem. */
let screen: number
let storage: Storage | null

beforeEach(() => {
    window = new Window()
    document = window.document as unknown as Document
    screen = 120
    storage = window.localStorage
})

afterEach(async () => {
    await window.happyDOM.close()
})

function made(): ResizeHandle {
    if (!document.documentElement.hasAttribute(PIN_ATTRIBUTE)) {
        document.documentElement.setAttribute(PIN_ATTRIBUTE, '')
    }
    const handle = createResizeHandle(document, {
        storage: () => storage,
        measure: () => ({ screen: screen * REM, rem: REM })
    })
    document.body.append(handle.element)
    handle.update()
    return handle
}

/** The width that the pinned page gives the drawer, as the head sets it; '' for the default. */
function chosen(): string {
    return document.documentElement.getAttribute(PIN_ATTRIBUTE) ?? ''
}

function value(handle: ResizeHandle, name: 'now' | 'min' | 'max'): number {
    return Number(handle.element.getAttribute(`aria-value${name}`))
}

function key(handle: ResizeHandle, name: string): boolean {
    const event = new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true
    })
    handle.element.dispatchEvent(event as unknown as Event)
    return event.defaultPrevented
}

function pointer(handle: ResizeHandle, type: string, x: number): void {
    const event = new window.PointerEvent(type, {
        pointerId: 7,
        clientX: x,
        button: 0,
        bubbles: true,
        cancelable: true
    })
    handle.element.dispatchEvent(event as unknown as Event)
}

describe('the width of the pinned drawer (issue 292)', () => {
    test('comes from the free space only: narrower from the wide width, 32 rem from 118 rem', () => {
        expect(widthLimits(104)).toEqual({ min: WIDTH_MIN, max: WIDTH_DEFAULT })
        expect(widthLimits(110)).toEqual({ min: WIDTH_MIN, max: 24 })
        expect(widthLimits(120)).toEqual({ min: WIDTH_MIN, max: WIDTH_MAX })
        expect(widthLimits(160)).toEqual({ min: WIDTH_MIN, max: WIDTH_MAX })
        // A screen below the wide width has no pinned drawer: the limits never cross.
        expect(widthLimits(90)).toEqual({ min: WIDTH_MIN, max: WIDTH_MIN })
    })

    test('the pinned drawer reads the width of the page, and the handle sits on its right edge', () => {
        expect(DRAWER_CSS).toMatch(
            /\.folders-drawer\[data-pinned\] \{[^}]*width: var\(--folders-drawer, 18rem\);/u
        )
        // The handle starts at the edge and lies outside the drawer: it never covers the rows of
        // the tree or their scroll bar, with a mouse or a finger.
        const rule = /\.folders-resize \{([^}]*)\}/u.exec(DRAWER_CSS)?.[1] ?? ''
        expect(rule).toContain('left-full')
        expect(rule).toContain('cursor-col-resize')
        expect(rule).not.toMatch(/right-/u)
        // A finger gets 24 px, the room between the drawer and the page (R186, WCAG 2.5.8).
        expect(rule).toContain('any-pointer-coarse:w-6')
    })
})

describe('the handle of the pinned drawer (issue 292)', () => {
    test('is a focusable window splitter with a name and the width in rem', () => {
        const handle = made()
        const element = handle.element
        expect(element.getAttribute('role')).toBe('separator')
        expect(element.getAttribute('aria-orientation')).toBe('vertical')
        expect(element.getAttribute('aria-label')).toBe('Resize the folders')
        expect(element.tabIndex).toBe(0)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT)
        expect(value(handle, 'min')).toBe(WIDTH_MIN)
        expect(value(handle, 'max')).toBe(WIDTH_MAX)
    })

    test('starts at the stored width, and shows a width that the screen cannot hold at its maximum', () => {
        storage?.setItem(WIDTH_KEY, '26')
        expect(value(made(), 'now')).toBe(26)
        screen = 110
        const narrow = made()
        expect(value(narrow, 'now')).toBe(24)
        expect(value(narrow, 'max')).toBe(24)
    })

    test('ignores a stored width that a reader cannot choose, and takes back what the head copied of it', () => {
        // '032' is 32 for a number, but the head copies its text, which has no rule of the style
        // sheet: the first paint has the default, and a drawer that grows then would move the page.
        for (const text of ['20.5', 'wide', '13', '33', ' 20', '032', '0020', '20.0']) {
            storage?.setItem(WIDTH_KEY, text)
            document.documentElement.setAttribute(PIN_ATTRIBUTE, text)
            expect(value(made(), 'now')).toBe(WIDTH_DEFAULT)
            expect(chosen()).toBe('')
        }
        // The head copies no stored width as the text "null": it goes too, and the page stays pinned.
        storage?.removeItem(WIDTH_KEY)
        document.documentElement.setAttribute(PIN_ATTRIBUTE, 'null')
        made()
        expect(chosen()).toBe('')
    })

    test('the arrow keys change the width by 1 rem, stored on the device, within the limits', () => {
        const handle = made()
        expect(key(handle, 'ArrowRight')).toBe(true)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT + 1)
        expect(chosen()).toBe(String(WIDTH_DEFAULT + 1))
        expect(storage?.getItem(WIDTH_KEY)).toBe(String(WIDTH_DEFAULT + 1))
        key(handle, 'ArrowLeft')
        key(handle, 'ArrowLeft')
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT - 1)
        for (let press = 0; press < 10; press += 1) key(handle, 'ArrowLeft')
        expect(value(handle, 'now')).toBe(WIDTH_MIN)
        expect(storage?.getItem(WIDTH_KEY)).toBe(String(WIDTH_MIN))
        // Another key is not the handle's: the page keeps it.
        expect(key(handle, 'Tab')).toBe(false)
    })

    test('leaves a key with Alt, Control or Meta to the browser (Alt+Left is Back)', () => {
        const handle = made()
        for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
            for (const name of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter']) {
                const event = new window.KeyboardEvent('keydown', {
                    key: name,
                    [modifier]: true,
                    bubbles: true,
                    cancelable: true
                })
                handle.element.dispatchEvent(event as unknown as Event)
                expect(event.defaultPrevented).toBe(false)
                expect(value(handle, 'now')).toBe(WIDTH_DEFAULT)
                expect(storage?.getItem(WIDTH_KEY)).toBeNull()
            }
        }
    })

    test('Home and End go to the minimum and to the maximum of this screen', () => {
        screen = 112
        const handle = made()
        expect(key(handle, 'End')).toBe(true)
        expect(value(handle, 'now')).toBe(26)
        expect(storage?.getItem(WIDTH_KEY)).toBe('26')
        expect(key(handle, 'Home')).toBe(true)
        expect(value(handle, 'now')).toBe(WIDTH_MIN)
        // A maximum between two whole rem: the next whole rem, which the style sheet clamps to it.
        screen = 112.5
        handle.update()
        key(handle, 'End')
        expect(value(handle, 'now')).toBe(26.5)
        expect(value(handle, 'max')).toBe(26.5)
        expect(chosen()).toBe('27')
        key(handle, 'ArrowLeft')
        expect(value(handle, 'now')).toBe(26)
        key(handle, 'ArrowRight')
        expect(value(handle, 'now')).toBe(26.5)
    })

    test('Enter and a double click give the default width back, and forget the choice', () => {
        const handle = made()
        key(handle, 'ArrowRight')
        expect(key(handle, 'Enter')).toBe(true)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT)
        expect(chosen()).toBe('')
        expect(storage?.getItem(WIDTH_KEY)).toBeNull()
        key(handle, 'End')
        handle.element.dispatchEvent(
            new window.MouseEvent('dblclick', { bubbles: true }) as unknown as Event
        )
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT)
        expect(chosen()).toBe('')
        expect(storage?.getItem(WIDTH_KEY)).toBeNull()
    })

    test('a drag follows the pointer, holds it, and keeps the width when it ends', () => {
        const handle = made()
        const start = WIDTH_DEFAULT * REM
        pointer(handle, 'pointerdown', start)
        expect(handle.element.hasPointerCapture(7)).toBe(true)
        expect(handle.element.hasAttribute('data-dragging')).toBe(true)
        pointer(handle, 'pointermove', start + 3 * REM)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT + 3)
        expect(chosen()).toBe(String(WIDTH_DEFAULT + 3))
        // Whole rem only: the style sheet has a rule for each.
        pointer(handle, 'pointermove', start + 2.4 * REM)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT + 2)
        // Nothing is stored before the drag ends.
        expect(storage?.getItem(WIDTH_KEY)).toBeNull()
        pointer(handle, 'pointerup', start + 2.4 * REM)
        expect(storage?.getItem(WIDTH_KEY)).toBe(String(WIDTH_DEFAULT + 2))
        expect(handle.element.hasPointerCapture(7)).toBe(false)
        expect(handle.element.hasAttribute('data-dragging')).toBe(false)
        // A move after the end is no drag.
        pointer(handle, 'pointermove', start)
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT + 2)
    })

    test('a drag stops at the limits of the screen', () => {
        screen = 110
        const handle = made()
        const start = WIDTH_DEFAULT * REM
        pointer(handle, 'pointerdown', start)
        pointer(handle, 'pointermove', start + 40 * REM)
        expect(value(handle, 'now')).toBe(24)
        pointer(handle, 'pointermove', start - 40 * REM)
        expect(value(handle, 'now')).toBe(WIDTH_MIN)
        pointer(handle, 'pointercancel', start)
        expect(storage?.getItem(WIDTH_KEY)).toBe(String(WIDTH_MIN))
    })

    test('a window that gets narrower clamps the width again, and keeps the choice for a wider one', () => {
        storage?.setItem(WIDTH_KEY, '30')
        const handle = made()
        expect(value(handle, 'now')).toBe(30)
        screen = 106
        handle.update()
        expect(value(handle, 'now')).toBe(20)
        expect(value(handle, 'max')).toBe(20)
        expect(storage?.getItem(WIDTH_KEY)).toBe('30')
        // A key starts from the width that shows.
        key(handle, 'ArrowLeft')
        expect(value(handle, 'now')).toBe(19)
        screen = 120
        handle.update()
        expect(value(handle, 'now')).toBe(19)
    })

    test('a storage that cannot be read gives the default, and one that cannot write keeps the width for the page', () => {
        storage = {
            getItem: (): never => {
                throw new Error('denied')
            },
            setItem: (): never => {
                throw new Error('full')
            },
            removeItem: (): never => {
                throw new Error('denied')
            }
        } as unknown as Storage
        const handle = made()
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT)
        key(handle, 'ArrowRight')
        expect(value(handle, 'now')).toBe(WIDTH_DEFAULT + 1)
        expect(chosen()).toBe(String(WIDTH_DEFAULT + 1))
        key(handle, 'Enter')
        expect(chosen()).toBe('')
        storage = null
        expect(value(made(), 'now')).toBe(WIDTH_DEFAULT)
    })
})
