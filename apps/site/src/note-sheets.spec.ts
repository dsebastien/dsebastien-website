import { describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { noteSheetsScript } from './note-sheets.ts'

// The script of the sheets of a phone (issue 141, R111), with a page in
// memory: a button, its sheet (a folding block), a link in it and a control
// outside. Its run in real browsers is in `ui/behavior.ui.ts`.

type Listener = (event: Record<string, unknown>) => void

class FakeNode {
    readonly listeners = new Map<string, Listener[]>()
    readonly attributes = new Map<string, string>()
    readonly children: FakeNode[] = []
    parent: FakeNode | undefined
    focused: { preventScroll?: boolean } | undefined
    open = false
    dataset: Record<string, string> = {}

    constructor(
        readonly tag: string,
        readonly page: FakePage
    ) {}

    add(child: FakeNode): FakeNode {
        child.parent = this
        this.children.push(child)
        return child
    }

    contains(node: unknown): boolean {
        for (let each = node; each instanceof FakeNode; each = each.parent) {
            if (each === this) return true
        }
        return false
    }

    matches(selector: string): boolean {
        return selector === this.tag
    }

    closest(selector: string): FakeNode | null {
        for (let each: FakeNode | undefined = this; each !== undefined; each = each.parent) {
            if (selector === 'a[href]' && each.tag === 'a') return each
        }
        return null
    }

    querySelector(selector: string): FakeNode | null {
        for (const child of this.children) {
            if (child.tag === selector) return child
            const found = child.querySelector(selector)
            if (found !== null) return found
        }
        return null
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null
    }

    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value)
    }

    hasAttribute(name: string): boolean {
        return this.attributes.has(name)
    }

    removeAttribute(name: string): void {
        this.attributes.delete(name)
    }

    addEventListener(name: string, listener: Listener): void {
        this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
    }

    focus(options: { preventScroll?: boolean } = {}): void {
        this.focused = options
        this.page.active = this
    }

    /** A click, as the browser sends it: to the node, then to the document. */
    click(): void {
        for (const listener of this.listeners.get('click') ?? []) listener({ target: this })
        let parent = this.parent
        while (parent !== undefined) {
            for (const listener of parent.listeners.get('click') ?? []) listener({ target: this })
            parent = parent.parent
        }
        this.page.send('click', { target: this })
    }
}

class FakePage {
    active: FakeNode | undefined
    readonly listeners = new Map<string, Listener[]>()
    readonly body = new FakeNode('body', this)
    readonly button = this.body.add(new FakeNode('button', this))
    readonly sheet = this.body.add(new FakeNode('details', this))
    readonly summary = this.sheet.add(new FakeNode('summary', this))
    readonly link = this.sheet.add(new FakeNode('a', this))
    readonly outside = this.body.add(new FakeNode('p', this))

    constructor() {
        this.button.setAttribute('aria-controls', 'outline-sheet')
        this.button.setAttribute('aria-expanded', 'false')
        this.button.dataset = { sheetButton: 'outline' }
        const page = this
        runInNewContext(noteSheetsScript, {
            Node: FakeNode,
            matchMedia: () => ({ addEventListener: () => undefined }),
            addEventListener: () => undefined,
            document: {
                get activeElement() {
                    return page.active ?? page.body
                },
                body: page.body,
                querySelector: () => null,
                querySelectorAll: (selector: string) =>
                    selector === '[data-sheet-button]' ? [page.button] : [],
                getElementById: (id: string) => (id === 'outline-sheet' ? page.sheet : null),
                addEventListener: (name: string, listener: Listener) => {
                    page.listeners.set(name, [...(page.listeners.get(name) ?? []), listener])
                }
            }
        })
    }

    send(name: string, event: Record<string, unknown>): void {
        for (const listener of this.listeners.get(name) ?? []) listener(event)
    }

    /** A change of the folding block, as its `toggle` event says it. */
    toggle(): void {
        for (const listener of this.sheet.listeners.get('toggle') ?? []) listener({})
    }

    get isOpen(): boolean {
        return this.sheet.hasAttribute('data-sheet-open')
    }
}

describe('a sheet of a phone', () => {
    test('opens on its button, opens its block and moves the focus to its summary with no scroll', () => {
        const page = new FakePage()
        page.button.focus()
        page.button.click()

        expect(page.isOpen).toBe(true)
        expect(page.sheet.open).toBe(true)
        expect(page.button.getAttribute('aria-expanded')).toBe('true')
        expect(page.active).toBe(page.summary)
        expect(page.summary.focused).toEqual({ preventScroll: true })
    })

    test('closes on Escape, and the focus goes back to its button with no scroll', () => {
        const page = new FakePage()
        page.button.click()
        let prevented = false
        page.send('keydown', {
            key: 'Escape',
            preventDefault: () => {
                prevented = true
            }
        })

        expect(prevented).toBe(true)
        expect(page.isOpen).toBe(false)
        expect(page.sheet.open).toBe(false)
        expect(page.button.getAttribute('aria-expanded')).toBe('false')
        expect(page.active).toBe(page.button)
        expect(page.button.focused).toEqual({ preventScroll: true })
    })

    test('closes on a second click of its button and on its summary', () => {
        const page = new FakePage()
        page.button.click()
        page.button.click()
        expect(page.isOpen).toBe(false)

        page.button.click()
        page.sheet.open = false
        page.toggle()
        expect(page.isOpen).toBe(false)
        expect(page.active).toBe(page.button)
    })

    test('closes on a click outside, and on a link of the sheet without taking the focus back', () => {
        const page = new FakePage()
        page.button.click()
        page.outside.click()
        expect(page.isOpen).toBe(false)

        page.button.click()
        page.link.focus()
        page.link.click()
        expect(page.isOpen).toBe(false)
        expect(page.active).toBe(page.link)
    })

    test('closes when the focus leaves it for another control, and leaves the focus there', () => {
        const page = new FakePage()
        page.button.click()
        for (const listener of page.sheet.listeners.get('focusout') ?? []) {
            listener({ relatedTarget: page.outside })
        }
        page.active = page.outside

        expect(page.isOpen).toBe(false)
        expect(page.button.getAttribute('aria-expanded')).toBe('false')
        expect(page.active).toBe(page.outside)
    })

    test('stays open when the focus moves inside it', () => {
        const page = new FakePage()
        page.button.click()
        for (const listener of page.sheet.listeners.get('focusout') ?? []) {
            listener({ relatedTarget: page.link })
        }

        expect(page.isOpen).toBe(true)
    })
})
