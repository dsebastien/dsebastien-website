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
    /** True once the script read the box of the node, as WebKit needs before a focus. */
    measured = false
    /** True when the node had its box read before it took the focus. */
    measuredAtFocus = false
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
        if (selector === 'a[href]' && this.tag === 'a') return this
        if (selector === '[popover]' && this.attributes.has('popover')) return this
        return this.parent?.closest(selector) ?? null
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

    getClientRects(): unknown[] {
        this.measured = true
        return []
    }

    focus(options: { preventScroll?: boolean } = {}): void {
        this.focused = options
        this.measuredAtFocus = this.measured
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
    /** The More button and the sheet of a phone that holds the button of a sheet, when `inMore`. */
    readonly more = this.body.add(new FakeNode('button', this))
    readonly menu = this.body.add(new FakeNode('div', this))
    readonly button: FakeNode
    readonly sheet = this.body.add(new FakeNode('details', this))
    readonly summary = this.sheet.add(new FakeNode('summary', this))
    readonly link = this.sheet.add(new FakeNode('a', this))
    readonly outside = this.body.add(new FakeNode('p', this))
    readonly readerToggle = this.body.add(new FakeNode('button', this))
    readonly root = { dataset: {} as Record<string, string> }
    observer: (() => void) | undefined

    constructor(inMore = false) {
        this.button = (inMore ? this.menu : this.body).add(new FakeNode('button', this))
        if (inMore) this.menu.setAttribute('popover', '')
        this.button.setAttribute('aria-controls', 'outline-sheet')
        this.button.setAttribute('aria-expanded', 'false')
        this.button.dataset = { sheetButton: 'outline' }
        const document = {
            body: this.body,
            querySelector: (selector: string) =>
                selector === '[data-reader-toggle="band"]'
                    ? this.readerToggle
                    : selector === '[data-more]'
                      ? this.more
                      : null,
            querySelectorAll: (selector: string) =>
                selector === '[data-sheet-button]' ? [this.button] : [],
            getElementById: (id: string) => (id === 'outline-sheet' ? this.sheet : null),
            addEventListener: (name: string, listener: Listener) => {
                this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
            }
        }
        Object.defineProperty(document, 'activeElement', { get: () => this.active ?? this.body })
        Object.defineProperty(document, 'documentElement', { get: () => this.root })
        const page = { watch: (callback: () => void) => (this.observer = callback) }
        runInNewContext(noteSheetsScript, {
            Node: FakeNode,
            MutationObserver: class {
                constructor(callback: () => void) {
                    page.watch(callback)
                }

                observe(): void {
                    // The page calls the callback when the reader mode changes.
                }
            },
            matchMedia: () => ({ addEventListener: () => undefined }),
            addEventListener: () => undefined,
            document
        })
    }

    /** The reader mode turns on or off, as the script of the reader sets it on the root. */
    reader(on: boolean): void {
        if (on) this.root.dataset['reader'] = 'on'
        else delete this.root.dataset['reader']
        this.observer?.()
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

    test('closes with its button in the More sheet: the focus goes back to the More button', () => {
        const page = new FakePage(true)
        page.button.click()
        page.send('keydown', { key: 'Escape', preventDefault: () => undefined })

        expect(page.isOpen).toBe(false)
        expect(page.active).toBe(page.more)
        expect(page.more.focused).toEqual({ preventScroll: true })
    })

    test('reads the box of its summary before it moves the focus there (WebKit)', () => {
        // WebKit refused the focus after the palette closed with a blur: the
        // summary of the sheet that the command showed had no box yet.
        const page = new FakePage()
        page.button.click()

        expect(page.active).toBe(page.summary)
        expect(page.summary.measuredAtFocus).toBe(true)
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
        // A press outside closes it: iOS Safari sends no click on plain text.
        page.send('pointerdown', { target: page.outside })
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

    test('a press on its button or inside it keeps it open', () => {
        const page = new FakePage()
        page.button.click()
        page.send('pointerdown', { target: page.link })
        page.send('pointerdown', { target: page.button })

        expect(page.isOpen).toBe(true)
    })

    test('closes when the reader mode turns on, and stays closed when it turns off', () => {
        const page = new FakePage()
        page.button.click()
        page.reader(true)

        expect(page.isOpen).toBe(false)
        expect(page.sheet.open).toBe(false)
        expect(page.button.getAttribute('aria-expanded')).toBe('false')
        page.reader(false)
        expect(page.isOpen).toBe(false)
    })

    test('gives the focus to the toggle of the reader mode when that mode closes it with the focus inside', () => {
        const page = new FakePage()
        page.button.click()
        page.reader(true)

        expect(page.active).toBe(page.readerToggle)
        expect(page.readerToggle.focused).toEqual({ preventScroll: true })
    })

    test('leaves the focus where it is when the reader mode closes it with the focus outside', () => {
        const page = new FakePage()
        page.button.click()
        page.outside.focus()
        page.reader(true)

        expect(page.isOpen).toBe(false)
        expect(page.active).toBe(page.outside)
    })
})
