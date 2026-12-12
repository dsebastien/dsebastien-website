// A stand-in for the `obsidian` module when the view of the plugin runs in
// the installed Chrome for a test (issue 238): a real layout, a real scroll
// and a real focus, which happy-dom has not. The bundle of the test maps
// `obsidian` to this file. When it loads, it adds the helpers that Obsidian
// adds to every element (`createDiv`, `empty`…), as Obsidian does before a
// plugin runs. A class that no test reaches yet throws when it is made, so
// that a test that reaches it fails with its name.

/** The options of the helpers of Obsidian that the view uses. */
interface DomInfo {
    readonly cls?: string | readonly string[]
    readonly text?: string
    readonly attr?: Readonly<Record<string, string | number | boolean | null>>
    readonly href?: string
    readonly type?: string
    readonly value?: string
    readonly placeholder?: string
    readonly title?: string
}

function createEl(
    this: HTMLElement,
    tag: string,
    info?: DomInfo | string,
    callback?: (element: HTMLElement) => void
): HTMLElement {
    const element = this.ownerDocument.createElement(tag)
    const options: DomInfo = typeof info === 'string' ? { cls: info } : (info ?? {})
    if (options.cls !== undefined) {
        element.className = typeof options.cls === 'string' ? options.cls : options.cls.join(' ')
    }
    if (options.text !== undefined) {
        element.textContent = options.text
    }
    for (const [name, value] of Object.entries(options.attr ?? {})) {
        if (value !== null && value !== false) {
            element.setAttribute(name, String(value))
        }
    }
    for (const name of ['href', 'type', 'value', 'placeholder', 'title'] as const) {
        const value = options[name]
        if (value !== undefined) {
            element.setAttribute(name, value)
        }
    }
    if (options.value !== undefined && element instanceof HTMLInputElement) {
        element.value = options.value
    }
    this.append(element)
    callback?.(element)
    return element
}

const helpers: Record<string, unknown> = {
    createEl,
    createDiv(this: HTMLElement, info?: DomInfo | string) {
        return createEl.call(this, 'div', info)
    },
    createSpan(this: HTMLElement, info?: DomInfo | string) {
        return createEl.call(this, 'span', info)
    },
    empty(this: HTMLElement) {
        this.replaceChildren()
    },
    setText(this: HTMLElement, text: string) {
        this.textContent = text
    },
    appendText(this: HTMLElement, text: string) {
        this.append(text)
    },
    addClass(this: HTMLElement, ...names: string[]) {
        this.classList.add(...names)
    },
    removeClass(this: HTMLElement, ...names: string[]) {
        this.classList.remove(...names)
    },
    toggleClass(this: HTMLElement, name: string, on: boolean) {
        this.classList.toggle(name, on)
    },
    hasClass(this: HTMLElement, name: string) {
        return this.classList.contains(name)
    },
    setAttr(this: HTMLElement, name: string, value: string) {
        this.setAttribute(name, value)
    }
}
for (const [name, value] of Object.entries(helpers)) {
    Object.defineProperty(HTMLElement.prototype, name, {
        value,
        configurable: true,
        writable: true
    })
}

/** A part of Obsidian that no test in the browser reaches yet. */
class Unused {
    readonly unused = true
    constructor() {
        throw new Error(`${new.target.name} of obsidian is not in the stand-in of the browser`)
    }
}

/** The suggestions under a text field of Obsidian: the stand-in shows none. */
export class AbstractInputSuggest {
    constructor(
        readonly app: unknown,
        readonly inputEl: HTMLInputElement
    ) {}
    close(): void {}
}
export class FuzzySuggestModal extends Unused {}
export class Setting extends Unused {}

/** The messages of the notices that the view showed, in order. */
export const shownNotices: string[] = []

/** A notice of Obsidian: the stand-in keeps its message in `shownNotices`. */
export class Notice {
    constructor(readonly message: string) {
        shownNotices.push(message)
    }
}

/** An icon of Obsidian: the stand-in names it on the element, with no image. */
export function setIcon(element: HTMLElement, icon: string): void {
    element.setAttribute('data-icon', icon)
}

/**
 * A view of Obsidian. The leaf gives the app, as in Obsidian. The view is
 * the last child of the body: `containerEl`, with `contentEl` in it (the
 * class `view-content`), that the page of the test sizes.
 */
export class ItemView {
    readonly app: unknown
    readonly containerEl: HTMLElement
    readonly contentEl: HTMLElement
    constructor(readonly leaf: { readonly app: unknown }) {
        this.app = leaf.app
        this.containerEl = document.body.createDiv({ cls: 'workspace-leaf-content' })
        this.contentEl = this.containerEl.createDiv({ cls: 'view-content' })
    }
    getState(): Record<string, unknown> {
        return {}
    }
    setState(): Promise<void> {
        return Promise.resolve()
    }
    registerDomEvent(element: EventTarget, type: string, listener: EventListener): void {
        element.addEventListener(type, listener)
    }
    registerEvent(): void {}
    registerInterval(id: number): number {
        return id
    }
}

/** A menu of Obsidian: the stand-in keeps the titles of its items, and shows nothing. */
export class Menu {
    readonly titles: string[] = []
    addItem(make: (item: unknown) => unknown): this {
        const item: Record<string, (value?: unknown) => unknown> = {}
        for (const name of ['setIcon', 'setChecked', 'setSection', 'setWarning', 'setDisabled']) {
            item[name] = () => item
        }
        item['setTitle'] = (title) => {
            this.titles.push(String(title))
            return item
        }
        item['onClick'] = () => item
        make(item)
        return this
    }
    addSeparator(): this {
        return this
    }
    showAtMouseEvent(): void {}
    showAtPosition(): void {}
}

/** A dialog of Obsidian: the classes of Obsidian, in the body while it is open. */
export class Modal {
    readonly contentEl: HTMLElement
    readonly #titleEl: HTMLElement
    readonly #shell: HTMLElement
    constructor(readonly app: unknown) {
        this.#shell = document.createElement('div')
        this.#shell.className = 'modal-container'
        const modal = this.#shell.createDiv({ cls: 'modal' })
        this.#titleEl = modal.createDiv({ cls: 'modal-title' })
        this.contentEl = modal.createDiv({ cls: 'modal-content' })
    }
    setTitle(title: string): this {
        this.#titleEl.textContent = title
        return this
    }
    onOpen(): void {}
    onClose(): void {}
    open(): void {
        document.body.append(this.#shell)
        this.onOpen()
    }
    close(): void {
        this.#shell.remove()
        this.onClose()
    }
}
