// The copy of a text of the publication center as plain text (issue 196):
// the report of a run, the plan of a dry run, the measures. A "Copy" button
// copies the text that the view shows, nothing more of the vault (rule 3),
// and a line beside it says that it is copied, or why not, in plain words
// (rule 23). Plain DOM only, so any part of the view can use it.

/** The elements whose text starts and ends a line of the copied text. */
const BLOCKS = new Set([
    'ADDRESS',
    'BLOCKQUOTE',
    'DD',
    'DETAILS',
    'DIV',
    'DL',
    'DT',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HR',
    'LI',
    'OL',
    'P',
    'PRE',
    'SECTION',
    'SUMMARY',
    'TABLE',
    'TR',
    'UL'
])

/** The elements that are controls, not text: their labels are never copied. */
const CONTROLS = new Set(['BUTTON', 'INPUT', 'PROGRESS', 'SELECT', 'SVG', 'TEXTAREA'])

/** The attribute of an element whose text is not part of the copy, such as the line of a copy. */
export const NO_COPY = 'data-no-copy'

/** The class of the line that says that a text is copied, or why not. */
export const COPIED_CLASS = 'vault-publish-copied'

/** True for an element, also of another window (a pop-out window of Obsidian has its own `Element`). */
function isElement(node: Node): node is Element {
    return node.nodeType === node.ELEMENT_NODE
}

/**
 * The text of an element as plain text: its text nodes in order, a line per
 * block (a line of a list, a summary), a line break for `<br>`, and the line
 * breaks of a `<pre>` kept. The labels of controls (buttons, fields) and the
 * parts marked `data-no-copy` are left out. A closed `<details>` gives its
 * lines too: the whole text, as the author opens it.
 */
export function plainText(root: Element): string {
    const out: string[] = []
    const newLine = (): void => {
        const last = out.at(-1)
        if (last !== undefined && !last.endsWith('\n')) {
            out.push('\n')
        }
    }
    const walk = (node: Node): void => {
        if (node.nodeType === node.TEXT_NODE) {
            out.push(node.textContent ?? '')
            return
        }
        if (!isElement(node)) {
            return
        }
        const tag = node.tagName.toUpperCase()
        if (CONTROLS.has(tag) || node.hasAttribute(NO_COPY)) {
            return
        }
        if (tag === 'BR') {
            out.push('\n')
            return
        }
        const block = BLOCKS.has(tag)
        if (block) {
            newLine()
        }
        for (const child of Array.from(node.childNodes)) {
            walk(child)
        }
        if (block) {
            newLine()
        }
    }
    walk(root)
    return out
        .join('')
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line, index, lines) => line !== '' || (index > 0 && lines[index - 1] !== ''))
        .join('\n')
        .trim()
}

/** The part of the clipboard that a copy needs: `navigator.clipboard` in Obsidian. */
export interface TextClipboard {
    writeText(text: string): Promise<void>
}

/** The plain line after a copy that failed: what the author can do instead (rule 23). */
export const NOT_COPIED =
    'Not copied: the clipboard did not take the text. Select the text and press Ctrl+C (Cmd+C on a Mac).'

/** The plain line after an empty text: nothing to copy. */
export const NOTHING_TO_COPY = 'Nothing to copy.'

/** The line after a copy that succeeded. */
export function copiedText(what: string): string {
    return `Copied ${what} as text.`
}

/** The options of a Copy button. */
export interface CopyButtonOptions {
    /** What the button copies, for the name of the button and the line, such as "the report". */
    readonly what: string
    /** The text to copy, read at each click: the text that the view shows. */
    readonly text: () => string
    /** The clipboard; by default the clipboard of the window. */
    readonly clipboard?: TextClipboard
}

/** The clipboard of the window of an element, or `undefined` when it has none. */
function clipboardOf(element: Element): TextClipboard | undefined {
    const view = element.ownerDocument.defaultView
    const clipboard: unknown = view?.navigator.clipboard
    return typeof clipboard === 'object' && clipboard !== null && 'writeText' in clipboard
        ? (clipboard as TextClipboard)
        : undefined
}

/**
 * Adds a "Copy" button to `parent`, and its line to `lineParent` (by
 * default `parent` too). A click, or Enter and Space from the keyboard,
 * copies the text as plain text; the line, which a screen reader reads,
 * says that it is copied or why not. The technical text of a
 * failure goes to the console only (rule 23). Returns the button and a
 * promise of the last copy, for the tests.
 */
export function addCopyButton(
    parent: HTMLElement,
    options: CopyButtonOptions,
    lineParent: HTMLElement = parent
): { readonly button: HTMLButtonElement; readonly copied: () => Promise<void> } {
    const document = parent.ownerDocument
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'vault-publish-copy'
    button.textContent = 'Copy'
    button.setAttribute('aria-label', `Copy ${options.what} as text`)
    button.setAttribute(NO_COPY, '')
    const line = document.createElement('span')
    line.className = COPIED_CLASS
    line.setAttribute('role', 'status')
    line.setAttribute('aria-live', 'polite')
    line.setAttribute(NO_COPY, '')
    parent.append(button)
    lineParent.append(line)
    let last: Promise<void> = Promise.resolve()
    button.addEventListener('click', () => {
        const text = options.text()
        line.textContent = ''
        if (text === '') {
            line.textContent = NOTHING_TO_COPY
            return
        }
        const clipboard = options.clipboard ?? clipboardOf(parent)
        if (clipboard === undefined) {
            console.warn('Vault Publish: no clipboard in this window')
            line.textContent = NOT_COPIED
            return
        }
        last = clipboard.writeText(text).then(
            () => {
                line.textContent = copiedText(options.what)
            },
            (error: unknown) => {
                console.warn(
                    `Vault Publish: the copy failed: ${error instanceof Error ? error.message : String(error)}`
                )
                line.textContent = NOT_COPIED
            }
        )
    })
    return { button, copied: () => last }
}
