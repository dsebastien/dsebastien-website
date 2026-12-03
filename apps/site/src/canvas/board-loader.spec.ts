import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { BoardAction, LiveBoard } from './board.ts'
import { startBoards, type BoardModule } from './board-loader.ts'
import { renderCanvas } from './render.ts'

// The script of a page with a board (issue 167, D28 point 6): it shows the
// bar, and loads the module of the zoom and the pan at the first use of a
// board, never with the page; the events that come while it loads are given
// to it. A DOM test, with a fake module.

let window: Window
let document: Document
let loads: number
let handled: string[]
let acts: BoardAction[]
let release: () => void

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/50+Field+guide/Board.canvas' })
    document = window.document as unknown as Document
    document.body.innerHTML = renderCanvas(
        {
            nodes: [{ id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 300, height: 100 }],
            edges: []
        },
        { title: 'Board', cardOf: () => ({ title: 'A', html: '<p>A</p>' }) }
    )
    loads = 0
    handled = []
    acts = []
    release = () => undefined
})

afterEach(async () => {
    await window.happyDOM.close()
})

/** Starts the script with a fake module, which loads when `release()` runs. */
function start(hover: boolean): void {
    Object.defineProperty(window, 'matchMedia', {
        value: (query: string) => ({
            matches: query === '(any-hover: hover)' && hover,
            media: query
        })
    })
    const board: LiveBoard = {
        act: (action) => acts.push(action),
        handle: (event) => handled.push(event.type)
    }
    const module: BoardModule = () => board
    startBoards(document, () => {
        loads += 1
        return new Promise((resolve) => {
            release = () => {
                resolve(module)
            }
        })
    })
}

function picture(): SVGSVGElement {
    const found = document.querySelector<SVGSVGElement>('[data-cv-picture]')
    if (found === null) throw new Error('no picture')
    return found
}

function wheel(deltaY: number): boolean {
    const event = new window.WheelEvent('wheel', {
        deltaY,
        bubbles: true,
        cancelable: true
    }) as unknown as Event
    picture().dispatchEvent(event)
    return !event.defaultPrevented
}

async function settled(): Promise<void> {
    release()
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
}

describe('with the page', () => {
    test('the bar shows and the picture takes the focus, but the module does not load', () => {
        start(true)

        expect(document.querySelector<HTMLElement>('[data-cv-controls]')?.hidden).toBe(false)
        expect(picture().getAttribute('tabindex')).toBe('0')
        expect(loads).toBe(0)
    })
})

describe('at the first use', () => {
    test('a pointer over the board loads the module, on a screen with a hover', () => {
        start(true)
        picture().dispatchEvent(new window.PointerEvent('pointerenter') as unknown as Event)

        expect(loads).toBe(1)
    })

    test('the first wheel and the first press are given to the module once it loads', async () => {
        start(true)

        // The first view is the whole canvas: a turn up is for the board, a turn down for the page.
        expect(wheel(-100)).toBe(false)
        expect(wheel(100)).toBe(true)
        picture().dispatchEvent(
            new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event
        )
        expect(loads).toBe(1)
        await settled()
        expect(handled).toEqual(['wheel', 'pointerdown'])
        // From here on, the module has its own listeners.
        wheel(-100)
        expect(handled).toHaveLength(2)
    })

    test('while the module loads, a key of the browser is not taken; a key of the board is kept', async () => {
        start(true)
        const press = (key: string, init: Record<string, boolean> = {}): boolean => {
            const event = new window.KeyboardEvent('keydown', {
                key,
                bubbles: true,
                cancelable: true,
                ...init
            }) as unknown as Event
            picture().dispatchEvent(event)
            return !event.defaultPrevented
        }

        expect(press('=', { ctrlKey: true })).toBe(true)
        expect(press('-', { ctrlKey: true })).toBe(true)
        expect(press('0', { metaKey: true })).toBe(true)
        expect(press('ArrowLeft', { altKey: true })).toBe(true)
        expect(press('a')).toBe(true)
        expect(press('+')).toBe(false)
        await settled()
        expect(handled).toEqual(['keydown'])
    })

    test('a button pressed before the module loads acts once it loads', async () => {
        start(true)
        document.querySelector<HTMLElement>('[data-cv-zoom="in"]')?.click()
        await settled()

        expect(acts).toEqual(['in'])
    })

    test('a board in a note keeps the first wheel of the page when it has no focus', () => {
        document.querySelector('[data-cv-board]')?.setAttribute('data-cv-embed', '')
        start(true)

        expect(wheel(-100)).toBe(true)
    })
})

describe('the pictures of the canvas (issue 170, D29)', () => {
    test('the script of the pictures loads at the first press of its button, never with the page', async () => {
        const started: Element[] = []
        let pictureLoads = 0
        Object.defineProperty(window, 'matchMedia', {
            value: (query: string) => ({ matches: query === '(any-hover: hover)', media: query })
        })
        startBoards(
            document,
            () => new Promise(() => undefined),
            () => {
                pictureLoads += 1
                return Promise.resolve((figure: HTMLElement) => {
                    started.push(figure)
                })
            }
        )
        const opener = document.querySelector<HTMLElement>('[data-cv-pictures]')

        expect(pictureLoads).toBe(0)
        opener?.click()
        expect(pictureLoads).toBe(1)
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
        expect(started).toEqual([document.querySelector('[data-cv-board]') as Element])
        // From here on, the script of the pictures has the button.
        opener?.click()
        expect(pictureLoads).toBe(1)
        // The board itself did not load.
        expect(loads).toBe(0)
    })

    // After the attack review: a script that failed to load once says so,
    // and the next press loads it again; a press while it loads loads nothing more.
    test('a script of the pictures that failed to load says so, and the next press tries again', async () => {
        const started: Element[] = []
        let pictureLoads = 0
        Object.defineProperty(window, 'matchMedia', {
            value: (query: string) => ({ matches: query === '(any-hover: hover)', media: query })
        })
        startBoards(
            document,
            () => new Promise(() => undefined),
            () => {
                pictureLoads += 1
                return pictureLoads === 1
                    ? Promise.reject(new Error('the network dropped'))
                    : Promise.resolve((figure: HTMLElement) => {
                          started.push(figure)
                      })
            }
        )
        const opener = document.querySelector<HTMLElement>('[data-cv-pictures]')
        const line = document.querySelector('[data-cv-status]')
        const turns = async (): Promise<void> => {
            for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
        }

        opener?.click()
        opener?.click()
        expect(pictureLoads).toBe(1)
        await turns()
        expect(line?.textContent).toBe('The picture could not be made. Try again.')
        expect(started).toEqual([])
        opener?.click()
        expect(pictureLoads).toBe(2)
        await turns()
        expect(started).toEqual([document.querySelector('[data-cv-board]') as Element])
        opener?.click()
        expect(pictureLoads).toBe(2)
    })

    // Issue 176 with 170: the picture is the canvas, not a state of the page. The script of
    // the pictures says in its line when a picture starts and when it ends; this script marks
    // the board for that time (`data-cv-plain`) and tells the module of the board (`cv-plain`),
    // which shows the board with no selection. A line that this script wrote before (a failed
    // load) is no picture.
    test('while a picture is made, the board is marked plain and told so; after it, no more', async () => {
        let pictureLoads = 0
        Object.defineProperty(window, 'matchMedia', {
            value: (query: string) => ({ matches: query === '(any-hover: hover)', media: query })
        })
        startBoards(
            document,
            () => new Promise(() => undefined),
            () => {
                pictureLoads += 1
                return pictureLoads === 1
                    ? Promise.reject(new Error('the network dropped'))
                    : Promise.resolve(() => undefined)
            }
        )
        const opener = document.querySelector<HTMLElement>('[data-cv-pictures]')
        const line = document.querySelector('[data-cv-status]')
        if (line === null) throw new Error('no line')
        const told: boolean[] = []
        picture().addEventListener('cv-plain', () => {
            told.push(picture().hasAttribute('data-cv-plain'))
        })
        const turns = async (): Promise<void> => {
            await new Promise((resolve) => setTimeout(resolve, 0))
        }

        opener?.click()
        await turns()
        expect(line.textContent).toBe('The picture could not be made. Try again.')
        opener?.click()
        await turns()
        expect(told).toEqual([])
        expect(picture().hasAttribute('data-cv-plain')).toBe(false)
        // Two pictures, as the script of the pictures writes its line: the start, then the end.
        for (const end of [
            'Downloaded as SVG.',
            'The picture could not be made. Try the other format.'
        ]) {
            line.textContent = 'Making the picture…'
            await turns()
            expect(picture().hasAttribute('data-cv-plain')).toBe(true)
            line.textContent = end
            await turns()
            expect(picture().hasAttribute('data-cv-plain')).toBe(false)
        }
        expect(told).toEqual([true, false, true, false])
    })
})

describe('a board that enters the page after the script ran (issue 166)', () => {
    test('stays static until the script runs again; a second run starts it alone', () => {
        start(true)
        const first = document.querySelector('[data-cv-board]')
        const later = first?.cloneNode(true) as HTMLElement
        later.querySelector('[data-cv-controls]')?.setAttribute('hidden', '')
        later.querySelector('[data-cv-picture]')?.removeAttribute('tabindex')
        document.body.append(later)

        expect(later.querySelector<HTMLElement>('[data-cv-controls]')?.hidden).toBe(true)
        start(true)
        expect(later.querySelector<HTMLElement>('[data-cv-controls]')?.hidden).toBe(false)
        // The first board is not started two times: one press loads one module.
        picture().dispatchEvent(new window.PointerEvent('pointerenter') as unknown as Event)
        expect(loads).toBe(1)
    })
})

describe('on a screen with no hover (R95)', () => {
    test('no hover listener: the module loads when the board comes into view', () => {
        const added: string[] = []
        // The listeners of the picture, where a hover listener would be.
        const target = picture()
        const original = target.addEventListener.bind(target)
        Object.defineProperty(target, 'addEventListener', {
            value: (...args: Parameters<typeof original>) => {
                added.push(args[0])
                original(...args)
            }
        })
        const observed: Element[] = []
        Object.defineProperty(window, 'IntersectionObserver', {
            value: class {
                constructor(
                    private readonly seen: (entries: { isIntersecting: boolean }[]) => void
                ) {}
                observe(element: Element): void {
                    observed.push(element)
                    this.seen([{ isIntersecting: true }])
                }
                disconnect(): void {}
            }
        })
        start(false)

        // The watch sees the listeners of the script.
        expect(added).toContain('wheel')
        expect(
            added.filter((type) => /^(pointer|mouse)(enter|leave|over|out)$/u.test(type))
        ).toEqual([])
        expect(observed).toEqual([picture() as unknown as Element])
        expect(loads).toBe(1)
    })
})
