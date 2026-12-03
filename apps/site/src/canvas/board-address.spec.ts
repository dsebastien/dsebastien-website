import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startBoard } from './board.ts'
import { startBoards } from './board-loader.ts'
import type { Canvas } from './cleaned.ts'
import { renderCanvas } from './render.ts'

// The address of a card (issue 177, point 14 of "The build" of the canonical
// form), at the seams of the module of the board (`startBoard()`) and of the
// script of the page (`startBoards()`): the board of `renderCanvas()` in a
// DOM at an address with a fragment. An address of a card flies to it and
// selects it; a fragment that names no card changes nothing; the address
// follows the selection with no new step of the history. The real events in
// the three browsers are `ui/canvas-address.ui.ts`. Invented names only.

const CANVAS: Canvas = {
    nodes: [
        { id: 'a1', type: 'text', text: 'Reed bed', x: 0, y: 0, width: 300, height: 100 },
        { id: 'b2', type: 'text', text: 'Clay layer', x: 404, y: 104, width: 300, height: 100 },
        { id: 'c3', type: 'text', text: 'Gravel', x: 0, y: 400, width: 300, height: 100 },
        { id: 'hidden9', type: 'withheld', x: 404, y: 400, width: 300, height: 100 }
    ],
    edges: [
        { id: 'e', fromNode: 'a1', toNode: 'b2' },
        { id: 'f', fromNode: 'c3', toNode: 'hidden9' }
    ]
}

const PAGE = 'https://notes.dsebastien.net/50+Field+guide/Board.canvas'
const WIDTH = 800

let window: Window | undefined

afterEach(async () => {
    await window?.happyDOM.close()
    window = undefined
})

interface Parts {
    readonly window: Window
    readonly document: Document
    readonly figure: HTMLElement
    readonly picture: SVGSVGElement
}

/** The page of the canvas at `address`, with a picture of `width` px (0: the board does not show). */
function pageAt(address: string, width = WIDTH): Parts {
    window = new Window({ url: address })
    const document = window.document as unknown as Document
    document.body.innerHTML = `<main>${renderCanvas(CANVAS, {
        title: 'Board',
        cardOf: (node) => ({
            title: node.type === 'text' ? node.text : node.id,
            html: `<p>${node.type === 'text' ? node.text : ''}</p>`
        })
    })}</main>`
    const figure = document.querySelector<HTMLElement>('[data-cv-board]')
    const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
    if (figure === null || picture === null) throw new Error('no board')
    const { width: frameWidth, height: frameHeight } = picture.viewBox.baseVal
    Object.defineProperty(picture, 'getBoundingClientRect', {
        value: () => {
            const height = (width * frameHeight) / frameWidth
            return { left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height }
        }
    })
    return { window, document, figure, picture }
}

function started(address: string): Parts {
    const parts = pageAt(address)
    if (startBoard(parts.figure) === undefined) throw new Error('the board did not start')
    return parts
}

const cardOf = (picture: Element, address: string): Element => {
    const card = picture.querySelector(`[data-cv-card="${address}"]`)
    if (card === null) throw new Error(`no card ${address}`)
    return card
}

/** The cards that are dimmed (the line of a card at 20 percent). */
function dimmed(picture: Element): string[] {
    return [...picture.querySelectorAll('[data-cv-card]')]
        .filter(
            (card) => card.querySelector(':scope > rect')?.getAttribute('stroke-opacity') === '.2'
        )
        .map((card) => card.getAttribute('data-cv-card') ?? '')
}

/** The view of a board after a click on a card, at an address with no fragment. */
function clickedView(address: string): string | null {
    const { window, picture } = started(PAGE)
    cardOf(picture, address).dispatchEvent(
        new (window as unknown as typeof globalThis).MouseEvent('click', { bubbles: true })
    )
    return picture.getAttribute('viewBox')
}

describe('opening an address of a card (issue 177)', () => {
    test('the board flies to the card as a click does, and selects it', async () => {
        const flown = clickedView('card-b2')
        await window?.happyDOM.close()
        const { window: page, picture } = started(`${PAGE}#card-b2`)

        expect(picture.getAttribute('viewBox')).toBe(flown)
        // Selected: its neighbor stays lit, the others are dimmed.
        expect(dimmed(picture)).toEqual(['card-c3'])
        expect(page.location.hash).toBe('#card-b2')
    })

    test('two canvases with the same id of a card: each page flies to its own card', () => {
        const { picture } = started(`${PAGE}#card-a1`)
        const box = cardOf(picture, 'card-a1').querySelector(':scope > rect')

        expect(box?.getAttribute('x')).toBe('0')
        expect(dimmed(picture)).toEqual(['card-c3'])
    })

    for (const fragment of [
        '#card-hidden9',
        '#card-gone',
        '#canvas-card-2',
        '#card-a1x',
        '#CARD-A1',
        '#card-a1%20',
        '#<img src=x onerror=alert(1)>',
        '#"],[data-cv-card',
        '#[data-cv-card]',
        `#card-${'a'.repeat(10_000)}`,
        '#',
        ''
    ]) {
        test(`a fragment that names no card changes nothing: ${fragment.slice(0, 40)}`, () => {
            const { window: page, document, figure, picture } = pageAt(`${PAGE}${fragment}`)
            const whole = picture.getAttribute('viewBox')
            const hash = page.location.hash
            if (startBoard(figure) === undefined) throw new Error('no board')

            expect(picture.getAttribute('viewBox')).toBe(whole)
            expect(dimmed(picture)).toEqual([])
            expect(page.location.hash).toBe(hash)
            expect(document.body.innerHTML).not.toContain('onerror')
            expect(document.body.innerHTML).not.toContain('a'.repeat(100))
            expect(document.querySelectorAll('img')).toHaveLength(0)
        })
    }
})

describe('the address follows the selection (issue 177)', () => {
    test('a click, the focus and Escape: the address names the selected card, then none, with no new step of the history', () => {
        const { window: page, picture } = started(`${PAGE}?from=x`)
        const steps = page.history.length

        cardOf(picture, 'card-b2').dispatchEvent(
            new (page as unknown as typeof globalThis).MouseEvent('click', { bubbles: true })
        )
        expect(page.location.href).toBe(`${PAGE}?from=x#card-b2`)
        ;(cardOf(picture, 'card-c3') as unknown as HTMLElement).focus()
        expect(page.location.hash).toBe('#card-c3')
        cardOf(picture, 'card-c3').dispatchEvent(
            new (page as unknown as typeof globalThis).KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true,
                cancelable: true
            })
        )
        expect(page.location.href).toBe(`${PAGE}?from=x`)
        expect(page.history.length).toBe(steps)
    })

    test('a pointer over a card changes nothing of the address', () => {
        const { window: page, picture } = started(`${PAGE}#card-a1`)

        cardOf(picture, 'card-c3').dispatchEvent(
            new (page as unknown as typeof globalThis).PointerEvent('pointerover', {
                bubbles: true
            })
        )
        expect(page.location.hash).toBe('#card-a1')
    })

    test('the mark of a picture of the canvas keeps the address and the card that it names', () => {
        const { window: page, picture } = started(`${PAGE}#card-a1`)

        picture.setAttribute('data-cv-plain', '')
        picture.dispatchEvent(new (page as unknown as typeof globalThis).Event('cv-plain'))
        expect(dimmed(picture)).toEqual([])
        expect(page.location.hash).toBe('#card-a1')
        picture.removeAttribute('data-cv-plain')
        picture.dispatchEvent(new (page as unknown as typeof globalThis).Event('cv-plain'))
        expect(dimmed(picture)).toEqual(['card-c3'])
        expect(page.location.hash).toBe('#card-a1')
    })
})

describe('the script of the page and an address of a card (issue 177)', () => {
    /** Starts the script of the page with a fake module; gives the number of loads. */
    function loadsAt(address: string, hover: boolean): number {
        const { window: page, document } = pageAt(address)
        Object.defineProperty(page, 'matchMedia', {
            value: (query: string) => ({ matches: query === '(any-hover: hover)' && hover })
        })
        Object.defineProperty(page, 'IntersectionObserver', {
            value: class {
                observe(): void {}
                disconnect(): void {}
            }
        })
        let loads = 0
        startBoards(document, () => {
            loads += 1
            return new Promise(() => undefined)
        })
        return loads
    }

    test('an address of a card of the board loads the module at once, with a hover or none', async () => {
        expect(loadsAt(`${PAGE}#card-b2`, true)).toBe(1)
        await window?.happyDOM.close()
        expect(loadsAt(`${PAGE}#card-b2`, false)).toBe(1)
    })

    test('any other address waits for the first use of the board', async () => {
        for (const fragment of ['', '#card-hidden9', '#card-gone', '#cv-bar', '#canvas-card-1']) {
            expect(loadsAt(`${PAGE}${fragment}`, true), fragment).toBe(0)
            await window?.happyDOM.close()
        }
    })
})
