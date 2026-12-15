import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startBoard, type LiveBoard } from './board.ts'
import type { Canvas } from './cleaned.ts'
import { renderCanvas } from './render.ts'
import { HINT_MS } from './view.ts'

// The zoom and the pan of a board (issue 167, D28), at the seam of the
// module: the board of `renderCanvas()` in a DOM, with the size of a screen
// given to the picture (happy-dom draws nothing). A board that says it is in
// a note (`data-cv-embed`, issue 166) keeps the scroll of its page. The real
// events in the three browsers are the UI tests (`ui/canvas.ui.ts`).

/** A canvas of 800 by 400 px (with the margin of the frame): its box shows it at its size. */
const CANVAS: Canvas = {
    nodes: [
        {
            id: 'a',
            type: 'text',
            text: 'A [link](https://example.org/)',
            x: 0,
            y: 0,
            width: 300,
            height: 100
        },
        { id: 'b', type: 'text', text: 'B', x: 404, y: 104, width: 300, height: 100 }
    ],
    edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }]
}

const WIDTH = 800

let window: Window
let document: Document

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/50+Field+guide/Board.canvas' })
    document = window.document as unknown as Document
})

afterEach(async () => {
    await window.happyDOM.close()
})

interface Parts {
    readonly board: LiveBoard
    readonly figure: HTMLElement
    readonly picture: SVGSVGElement
}

/** The board of the canvas, started; `embed` marks it as a board in a note. */
function started(embed = false): Parts {
    document.body.innerHTML = `<main>${renderCanvas(CANVAS, {
        title: 'Board',
        cardOf: (node) => ({
            title: node.id,
            html: node.id === 'a' ? '<p>A <a href="https://example.org/">link</a></p>' : '<p>B</p>'
        })
    })}</main>`
    const figure = document.querySelector<HTMLElement>('[data-cv-board]')
    const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
    if (figure === null || picture === null) throw new Error('no board')
    if (embed) figure.setAttribute('data-cv-embed', '')
    picture.setAttribute('tabindex', '0')
    const { width, height } = picture.viewBox.baseVal
    // The picture is as wide as its column, and as high as its shape says.
    Object.defineProperty(picture, 'getBoundingClientRect', {
        value: () => ({
            left: 0,
            top: 0,
            x: 0,
            y: 0,
            width: WIDTH,
            height: (WIDTH * height) / width,
            right: WIDTH,
            bottom: (WIDTH * height) / width
        })
    })
    const board = startBoard(figure)
    if (board === undefined) throw new Error('the board did not start')
    return { board, figure, picture }
}

function viewBox(picture: SVGSVGElement): number[] {
    return (picture.getAttribute('viewBox') ?? '').split(' ').map(Number)
}

/** Sends a wheel over the middle of the picture; true when the page keeps its scroll. */
function wheel(picture: SVGSVGElement, deltaY: number, ctrlKey = false): boolean {
    const event = new window.WheelEvent('wheel', {
        deltaY,
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    // The wheel event of happy-dom has no place and no keys of a mouse.
    for (const [name, value] of Object.entries({
        clientX: 400,
        clientY: 200,
        ctrlKey,
        metaKey: false
    })) {
        Object.defineProperty(event, name, { value })
    }
    picture.dispatchEvent(event)
    return !event.defaultPrevented
}

function pointer(target: Element, type: string, x: number, y: number, buttons = 1): boolean {
    const event = new window.PointerEvent(type, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    target.dispatchEvent(event)
    return !event.defaultPrevented
}

function click(target: Element): boolean {
    const event = new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    target.dispatchEvent(event)
    return !event.defaultPrevented
}

function key(target: Element, name: string): boolean {
    const event = new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    target.dispatchEvent(event)
    return !event.defaultPrevented
}

/** Sends a touch event with fingers at these places; true when the page keeps the gesture. */
function touch(picture: SVGSVGElement, type: string, places: readonly [number, number][]): boolean {
    const touches = places.map(
        ([clientX, clientY], identifier) =>
            new window.Touch({ identifier, target: picture as never, clientX, clientY })
    )
    const event = new window.TouchEvent(type, {
        touches,
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    picture.dispatchEvent(event)
    return !event.defaultPrevented
}

describe('the wheel', () => {
    test('on the page of a canvas, a turn up zooms in at the pointer', () => {
        const { picture } = started()
        const before = viewBox(picture)

        expect(wheel(picture, -200)).toBe(false)
        const after = viewBox(picture)
        expect(after[2]).toBeLessThan(before[2] ?? 0)
        // The point under the pointer (the middle) stays: the middle of the view is the same.
        expect((after[0] ?? 0) + (after[2] ?? 0) / 2).toBeCloseTo(
            (before[0] ?? 0) + (before[2] ?? 0) / 2
        )
    })

    test('at the whole canvas, a turn down scrolls the page', () => {
        const { picture } = started()
        const before = picture.getAttribute('viewBox')

        expect(wheel(picture, 200)).toBe(true)
        expect(picture.getAttribute('viewBox')).toBe(before)
    })

    test('at four times the size, a turn up scrolls the page', () => {
        const { picture } = started()
        for (let turn = 0; turn < 20; turn += 1) wheel(picture, -400)

        expect(viewBox(picture)[2]).toBeCloseTo(WIDTH / 4)
        expect(wheel(picture, -200)).toBe(true)
    })
})

describe('a board in a note (an embed, issue 166) is no scroll trap', () => {
    test('with no focus, the wheel over it scrolls the page', () => {
        const { picture } = started(true)
        const before = picture.getAttribute('viewBox')

        expect(wheel(picture, -200)).toBe(true)
        expect(picture.getAttribute('viewBox')).toBe(before)
    })

    test('the control key zooms it (the pinch of a trackpad)', () => {
        const { picture } = started(true)
        const before = viewBox(picture)

        expect(wheel(picture, -200, true)).toBe(false)
        expect(viewBox(picture)[2]).toBeLessThan(before[2] ?? 0)
    })

    test('a press gives it the focus, and then the wheel zooms it', () => {
        const { picture } = started(true)
        pointer(picture, 'pointerdown', 100, 100)
        pointer(picture, 'pointerup', 100, 100, 0)
        const before = viewBox(picture)

        expect(document.activeElement).toBe(picture as unknown as Element)
        expect(wheel(picture, -200)).toBe(false)
        expect(viewBox(picture)[2]).toBeLessThan(before[2] ?? 0)
    })

    test('when it fills the screen, the wheel zooms it', () => {
        const { board, picture } = started(true)
        Object.defineProperty(document.querySelector('[data-cv-full]'), 'requestFullscreen', {
            value: undefined
        })
        board.act('full')

        expect(document.querySelector('[data-cv-full]')?.hasAttribute('data-graph-maximized')).toBe(
            true
        )
        expect(wheel(picture, -200)).toBe(false)
    })

    test('a drag moves it', () => {
        const { picture } = started(true)
        const before = viewBox(picture)
        pointer(picture, 'pointerdown', 100, 100)
        pointer(picture, 'pointermove', 150, 120)

        expect(viewBox(picture)[0]).toBeLessThan(before[0] ?? 0)
    })
})

describe('a drag', () => {
    test('from a link moves the board, and the click that ends it opens nothing', () => {
        const { picture } = started()
        wheel(picture, -400)
        const link = picture.querySelector('a')
        if (link === null) throw new Error('no link on the board')
        const before = viewBox(picture)
        pointer(link, 'pointerdown', 100, 100)
        pointer(link, 'pointermove', 140, 100)
        pointer(link, 'pointerup', 140, 100, 0)

        expect(viewBox(picture)[0]).toBeLessThan(before[0] ?? 0)
        expect(click(link)).toBe(false)
    })

    test('a press that moves less than 5 px stays a click', () => {
        const { picture } = started()
        const link = picture.querySelector('a')
        if (link === null) throw new Error('no link on the board')
        const before = picture.getAttribute('viewBox')
        pointer(link, 'pointerdown', 100, 100)
        pointer(link, 'pointermove', 103, 100)
        pointer(link, 'pointerup', 103, 100, 0)

        expect(picture.getAttribute('viewBox')).toBe(before)
        expect(click(link)).toBe(true)
    })

    test('the text of a card on the board cannot be selected', () => {
        const { picture } = started()
        const event = new window.Event('selectstart', { bubbles: true, cancelable: true })
        picture.querySelector('p')?.dispatchEvent(event as unknown as Event)

        expect(event.defaultPrevented).toBe(true)
    })
})

describe('the fingers', () => {
    test('two fingers zoom and move the board, and the page keeps none of it', () => {
        const { picture } = started()
        const before = viewBox(picture)

        expect(
            touch(picture, 'touchstart', [
                [300, 200],
                [500, 200]
            ])
        ).toBe(false)
        expect(
            touch(picture, 'touchmove', [
                [200, 200],
                [600, 200]
            ])
        ).toBe(false)
        expect(viewBox(picture)[2]).toBeCloseTo((before[2] ?? 0) / 2)
    })

    test('one finger scrolls the page', () => {
        const { picture } = started()
        wheel(picture, -400)
        const before = picture.getAttribute('viewBox')

        expect(touch(picture, 'touchstart', [[300, 200]])).toBe(true)
        expect(touch(picture, 'touchmove', [[300, 100]])).toBe(true)
        expect(picture.getAttribute('viewBox')).toBe(before)
    })

    test('in the full screen, one finger moves the board, and its tap stays a tap', () => {
        const { board, picture } = started()
        Object.defineProperty(document.querySelector('[data-cv-full]'), 'requestFullscreen', {
            value: undefined
        })
        board.act('full')
        wheel(picture, -400)
        const before = viewBox(picture)

        expect(touch(picture, 'touchstart', [[300, 200]])).toBe(true)
        expect(touch(picture, 'touchmove', [[300, 100]])).toBe(false)
        expect(viewBox(picture)[1]).toBeGreaterThan(before[1] ?? 0)
    })
})

// Issue 189, decision of the author: one finger scrolls the page, and after a
// drag of one finger a short hint over the board says how to move it.
describe('the hint of one finger', () => {
    const HINT = 'Use two fingers to move the canvas, or open it in full screen'
    const hintOf = (): HTMLElement => {
        const hint = document.querySelector<HTMLElement>('[data-cv-hint]')
        if (hint === null) throw new Error('no hint')
        return hint
    }

    test('is a polite live line over the board, empty at first', () => {
        started()
        const hint = hintOf()
        expect(hint.getAttribute('aria-live')).toBe('polite')
        expect(hint.textContent).toBe('')
        expect(hint.parentElement?.hasAttribute('data-cv-full')).toBe(true)
    })

    test('shows after a drag of one finger, and hides after a few seconds', async () => {
        const { picture } = started()
        touch(picture, 'touchstart', [[300, 200]])
        // A move shorter than a drag is no drag.
        touch(picture, 'touchmove', [[300, 198]])
        expect(hintOf().textContent).toBe('')
        touch(picture, 'touchmove', [[300, 150]])
        expect(hintOf().textContent).toBe(HINT)
        touch(picture, 'touchend', [])
        expect(HINT_MS).toBeGreaterThanOrEqual(2000)
        expect(HINT_MS).toBeLessThanOrEqual(4000)
        const start = Date.now()
        // The timers of the page: the line empties after HINT_MS.
        await window.happyDOM.waitUntilComplete()
        expect(Date.now() - start).toBeGreaterThanOrEqual(HINT_MS - 100)
        expect(hintOf().textContent).toBe('')
    })

    test('hides at once when two fingers take the board', () => {
        const { picture } = started()
        touch(picture, 'touchstart', [[300, 200]])
        touch(picture, 'touchmove', [[300, 100]])
        expect(hintOf().textContent).toBe(HINT)
        touch(picture, 'touchstart', [
            [300, 100],
            [500, 100]
        ])
        expect(hintOf().textContent).toBe('')
    })

    test('does not show in the full screen, where one finger moves the board', () => {
        const { board, picture } = started()
        Object.defineProperty(document.querySelector('[data-cv-full]'), 'requestFullscreen', {
            value: undefined
        })
        board.act('full')
        touch(picture, 'touchstart', [[300, 200]])
        touch(picture, 'touchmove', [[300, 100]])
        expect(hintOf().textContent).toBe('')
    })
})

describe('the keys and the buttons', () => {
    test('with the focus, the arrows move, + and - zoom, 0 shows the whole canvas', () => {
        const { picture } = started()
        const whole = picture.getAttribute('viewBox')

        expect(key(picture, '+')).toBe(false)
        const near = viewBox(picture)
        expect(near[2]).toBeCloseTo(WIDTH / 1.25)
        key(picture, 'ArrowRight')
        expect(viewBox(picture)[0]).toBeGreaterThan(near[0] ?? 0)
        key(picture, 'ArrowDown')
        expect(viewBox(picture)[1]).toBeGreaterThan(near[1] ?? 0)
        key(picture, '-')
        expect(viewBox(picture)[2]).toBeCloseTo(WIDTH)
        key(picture, '+')
        key(picture, '0')
        expect(picture.getAttribute('viewBox')).toBe(whole)
        // Another key is for the page.
        expect(key(picture, 'a')).toBe(true)
    })

    test('a key of a link of a card is for the link', () => {
        const { picture } = started()
        const link = picture.querySelector('a')
        if (link === null) throw new Error('no link on the board')

        expect(key(link, 'ArrowDown')).toBe(true)
    })

    test('the buttons zoom in, zoom out and show the whole canvas', () => {
        const { figure, picture } = started()
        const whole = picture.getAttribute('viewBox')
        const button = (selector: string): Element => {
            const found = figure.querySelector(selector)
            if (found === null) throw new Error(`no button ${selector}`)
            return found
        }

        click(button('[data-cv-zoom="in"]'))
        expect(viewBox(picture)[2]).toBeCloseTo(WIDTH / 1.25)
        click(button('[data-cv-zoom="in"]'))
        click(button('[data-cv-zoom="out"]'))
        expect(viewBox(picture)[2]).toBeCloseTo(WIDTH / 1.25)
        click(button('[data-cv-fit]'))
        expect(picture.getAttribute('viewBox')).toBe(whole)
    })

    test('the full screen button is a toggle; where the browser has none the board covers the window', () => {
        const { figure } = started()
        const full = figure.querySelector('[data-cv-full]')
        const button = figure.querySelector('[data-cv-fullscreen]')
        Object.defineProperty(full, 'requestFullscreen', { value: undefined })
        if (button === null) throw new Error('no button')

        click(button)
        expect(button.getAttribute('aria-pressed')).toBe('true')
        expect(full?.hasAttribute('data-graph-maximized')).toBe(true)
        key(document.body, 'Escape')
        expect(button.getAttribute('aria-pressed')).toBe('false')
    })
})

describe('the full screen and the keyboard', () => {
    test('Escape leaves the cover of the window, and the focus goes back to its button', () => {
        const { figure, picture } = started()
        const full = figure.querySelector('[data-cv-full]')
        const button = figure.querySelector<HTMLElement>('[data-cv-fullscreen]')
        Object.defineProperty(full, 'requestFullscreen', { value: undefined })
        if (button === null) throw new Error('no button')
        click(button)
        picture.focus()
        key(picture, 'Escape')

        expect(full?.hasAttribute('data-graph-maximized')).toBe(false)
        expect(document.activeElement).toBe(button as unknown as Element)
    })

    test('the views change at once: no motion for any reader', () => {
        const { board, picture } = started()
        const whole = picture.getAttribute('viewBox')
        board.act('in')

        // In the same task: nothing waits for a frame.
        expect(picture.getAttribute('viewBox')).not.toBe(whole)
    })
})

describe('titles from far, text from near, a flight to a card (issue 168, D22)', () => {
    /** The cards whose text shows. */
    const nearCards = (picture: SVGSVGElement): number =>
        [...picture.querySelectorAll('foreignObject')].filter(
            (text) => text.getAttribute('display') !== 'none'
        ).length
    const titlesShown = (picture: SVGSVGElement): boolean =>
        [...picture.querySelectorAll('[data-cv-far]')].every(
            (title) => title.getAttribute('display') !== 'none'
        )
    const cardOf = (picture: SVGSVGElement, index: number): Element => {
        const card = picture.querySelectorAll('[data-cv-card]')[index]
        if (card === undefined) throw new Error('no card')
        return card
    }

    test('near (the canvas at its size), the cards show their text; a card is a stop of the keys', () => {
        const { picture } = started()

        expect(nearCards(picture)).toBe(2)
        expect(titlesShown(picture)).toBe(false)
        expect(cardOf(picture, 0).getAttribute('tabindex')).toBe('0')
    })

    test('a click on a card flies to it and fits it; 0 and Escape show the whole canvas, each time the same', () => {
        const { picture } = started()
        const whole = picture.getAttribute('viewBox')
        const card = cardOf(picture, 1)

        click(card)
        const flown = picture.getAttribute('viewBox')
        // The card of 300 by 100 units fills nine tenths of the box of 800 px.
        expect(viewBox(picture)[2]).toBeCloseTo(300 / 0.9)
        key(picture, '0')
        expect(picture.getAttribute('viewBox')).toBe(whole)
        click(card)
        expect(picture.getAttribute('viewBox')).toBe(flown)
        expect(key(picture, 'Escape')).toBe(false)
        expect(picture.getAttribute('viewBox')).toBe(whole)
    })

    test('with the keys: a card takes the focus, Enter flies to it, 0 on it shows the whole canvas', () => {
        const { picture } = started()
        const whole = picture.getAttribute('viewBox')
        const card = cardOf(picture, 0) as unknown as HTMLElement
        card.focus()

        expect(key(card, 'Enter')).toBe(false)
        expect(picture.getAttribute('viewBox')).not.toBe(whole)
        expect(document.activeElement).toBe(card as unknown as Element)
        key(card, '0')
        expect(picture.getAttribute('viewBox')).toBe(whole)
        // The keys of the browser stay its own: Tab, and a key with Ctrl.
        expect(key(card, 'Tab')).toBe(true)
        const control = new window.KeyboardEvent('keydown', {
            key: '0',
            ctrlKey: true,
            bubbles: true,
            cancelable: true
        }) as unknown as Event
        card.dispatchEvent(control)
        expect(control.defaultPrevented).toBe(false)
    })

    test('the line of a card with the focus of the keys is wide at every scale, and narrow again after', () => {
        const { picture } = started()
        const card = cardOf(picture, 0) as unknown as HTMLElement
        const line = card.querySelector(':scope > rect')
        // happy-dom knows no `:focus-visible`: the focus came from the keys.
        const matches = card.matches.bind(card)
        Object.defineProperty(card, 'matches', {
            value: (selector: string) => selector === ':focus-visible' || matches(selector)
        })
        const focus = (target: Element, type: string): void => {
            target.dispatchEvent(new window.FocusEvent(type, { bubbles: true }) as unknown as Event)
        }
        focus(card, 'focusin')

        expect(line?.getAttribute('stroke-width')).toBe('4')
        expect(line?.getAttribute('vector-effect')).toBe('non-scaling-stroke')
        focus(card, 'focusout')
        expect(line?.getAttribute('stroke-width')).toBe('2')
        // The focus of the picture changes no line.
        focus(picture, 'focusin')
        expect(picture.querySelector('rect')?.getAttribute('stroke-width')).toBe('2')
    })

    test('a click that a capture of the pointer gives to the picture flies to the card under it', () => {
        const { picture } = started()
        const whole = picture.getAttribute('viewBox')
        const title = cardOf(picture, 1).querySelector('[data-cv-far] rect')
        Object.defineProperty(document, 'elementFromPoint', { value: () => title })

        click(picture)
        expect(picture.getAttribute('viewBox')).not.toBe(whole)
    })

    test('a click on a link of a card opens it: no flight', () => {
        const { picture } = started()
        const whole = picture.getAttribute('viewBox')
        const link = picture.querySelector('a')
        if (link === null) throw new Error('no link on the board')

        click(link)
        expect(picture.getAttribute('viewBox')).toBe(whole)
    })

    test('in the full screen, Escape is for the full screen, not for the view', () => {
        const { figure, picture } = started()
        const full = figure.querySelector('[data-cv-full]')
        const button = figure.querySelector('[data-cv-fullscreen]')
        Object.defineProperty(full, 'requestFullscreen', { value: undefined })
        if (button === null) throw new Error('no button')
        click(button)
        click(cardOf(picture, 1))
        const flown = picture.getAttribute('viewBox')
        key(picture, 'Escape')

        expect(full?.hasAttribute('data-graph-maximized')).toBe(false)
        expect(picture.getAttribute('viewBox')).toBe(flown)
    })
})

describe('a large canvas, far', () => {
    test('at the first view the cards show their titles; a flight shows the text of the card', () => {
        const nodes: Canvas['nodes'] = Array.from({ length: 24 }, (_, index) => ({
            id: `n${String(index)}`,
            type: 'text' as const,
            text: `Bed ${String(index)}`,
            x: (index % 6) * 2000,
            y: Math.floor(index / 6) * 1500,
            width: 1600,
            height: 1000
        }))
        document.body.innerHTML = renderCanvas(
            { nodes, edges: [] },
            {
                title: 'Large',
                cardOf: (node) => ({
                    title: node.type === 'text' ? node.text : '',
                    html: '<p>Card <a href="/x">x</a></p>'
                })
            }
        )
        const figure = document.querySelector<HTMLElement>('[data-cv-board]')
        const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
        if (figure === null || picture === null) throw new Error('no board')
        Object.defineProperty(picture, 'getBoundingClientRect', {
            value: () => ({
                left: 0,
                top: 0,
                x: 0,
                y: 0,
                width: 1200,
                height: 900,
                right: 1200,
                bottom: 900
            })
        })
        startBoard(figure)
        const shown = (): number =>
            [...picture.querySelectorAll('foreignObject')].filter(
                (text) => text.getAttribute('display') !== 'none'
            ).length
        expect(shown()).toBe(0)
        const card = picture.querySelectorAll('[data-cv-card]')[7]
        if (card === undefined) throw new Error('no card')
        // The focus in the text of a card stays on its card when the text goes.
        click(card)
        expect(shown()).toBe(24)
        const link = card.querySelector('a') as unknown as HTMLElement
        link.focus()
        key(picture, '0')
        expect(shown()).toBe(0)
        expect(document.activeElement).toBe(card)
    })

    test('a first view from far changes no attribute of the cards: the static board is far', async () => {
        const nodes: Canvas['nodes'] = Array.from({ length: 4 }, (_, index) => ({
            id: `n${String(index)}`,
            type: 'text' as const,
            text: `Bed ${String(index)}`,
            x: index * 4000,
            y: 0,
            width: 3000,
            height: 2000
        }))
        document.body.innerHTML = renderCanvas(
            { nodes, edges: [] },
            { title: 'Far', cardOf: () => ({ title: 'Bed', html: '<p>Bed</p>' }) }
        )
        const figure = document.querySelector<HTMLElement>('[data-cv-board]')
        const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
        if (figure === null || picture === null) throw new Error('no board')
        Object.defineProperty(picture, 'getBoundingClientRect', {
            value: () => ({
                left: 0,
                top: 0,
                x: 0,
                y: 0,
                width: 800,
                height: 600,
                right: 800,
                bottom: 600
            })
        })
        const parts = (): string[] =>
            [...picture.querySelectorAll('[data-cv-near],[data-cv-far]')].map(
                (part) => part.getAttribute('display') ?? ''
            )
        // A mark that the module would undo if it wrote the far view again.
        picture.querySelector('foreignObject')?.setAttribute('display', 'inline')
        const before = parts()
        startBoard(figure)
        await Promise.resolve()

        expect(before).toContain('inline')
        expect(parts()).toEqual(before)
    })
})

describe('a large canvas', () => {
    test('30,000 units and 2,000 cards: the first use and a drag write no card', () => {
        const nodes: Canvas['nodes'] = Array.from({ length: 2000 }, (_, index) => ({
            id: `n${String(index)}`,
            type: 'text' as const,
            text: `Card ${String(index)}`,
            x: (index % 50) * 610,
            y: Math.floor(index / 50) * 750,
            width: 400,
            height: 200
        }))
        document.body.innerHTML = renderCanvas(
            { nodes, edges: [] },
            { title: 'Large', cardOf: (node) => ({ title: node.id, html: '<p>Card</p>' }) }
        )
        const figure = document.querySelector<HTMLElement>('[data-cv-board]')
        const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
        if (figure === null || picture === null) throw new Error('no board')
        expect(picture.viewBox.baseVal.width).toBeGreaterThan(30_000)
        Object.defineProperty(picture, 'getBoundingClientRect', {
            value: () => ({
                left: 0,
                top: 0,
                x: 0,
                y: 0,
                width: 1200,
                height: 900,
                right: 1200,
                bottom: 900
            })
        })
        // The writes in the DOM, counted: a slow runner changes the time, not the count.
        const writes = new window.MutationObserver(() => undefined) as unknown as MutationObserver
        writes.observe(document.body, {
            attributes: true,
            childList: true,
            characterData: true,
            subtree: true
        })
        startBoard(figure)
        // The start prepares each card once: its stop of the keys and its line (`lit.ts`).
        const atStart = writes.takeRecords()
        wheel(picture, -400)
        pointer(picture, 'pointerdown', 100, 100)
        for (let step = 1; step <= 200; step += 1)
            pointer(picture, 'pointermove', 100 + step, 100 + step)
        pointer(picture, 'pointerup', 300, 300, 0)
        const events = 1 + 1 + 200 + 1
        const atUse = writes.takeRecords()
        writes.disconnect()
        const inCards = atUse.filter((record) => {
            const node = record.target
            const element = node.nodeType === 1 ? (node as Element) : node.parentElement
            return element?.closest('[data-cv-card]') != null
        })

        expect(atStart.length).toBeLessThanOrEqual(4 * nodes.length + 4)
        // The module touches one attribute per event, never the cards: the viewBox of the picture.
        expect(atUse.length).toBeGreaterThan(0)
        expect(atUse.length).toBeLessThanOrEqual(events)
        expect(inCards).toHaveLength(0)
        expect(
            new Set(atUse.map((record) => `${record.type} ${record.attributeName ?? ''}`))
        ).toEqual(new Set(['attributes viewBox']))
        expect(atUse.every((record) => record.target === picture)).toBe(true)
        // The render of 2,000 cards in happy-dom is slow on a slow runner: not what is checked.
    }, 20_000)
})

test('the module writes the viewBox only: no style attribute', () => {
    const { board, picture } = started()
    wheel(picture, -200)
    pointer(picture, 'pointerdown', 100, 100)
    pointer(picture, 'pointermove', 160, 100)
    pointer(picture, 'pointerup', 160, 100, 0)
    key(picture, 'ArrowLeft')
    board.act('fit')

    expect(document.querySelectorAll('[style]')).toHaveLength(0)
})
