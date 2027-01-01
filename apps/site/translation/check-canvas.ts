import { shown, type Pair } from './check-tree.ts'

// The comparison of two canvases, on the bytes of the JSON: every sign and
// every value is the same, in the same order, but for the text of a text card
// and the label of a group and of an edge. Those two are compared as texts.

/** One sign, one value or one white space of a JSON text. */
const TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+|\s+|"/gsu

/** A text of a canvas that a translation can change. */
export interface CanvasText {
    /** `text` for a text card, `label` for the label of a group and of an edge. */
    readonly kind: 'text' | 'label'
    readonly where: string
    readonly source: string
    readonly result: string
}

interface Item {
    readonly path: readonly (string | number)[]
    readonly token: string
}

/** The tokens of a JSON text, each with the place of its value. */
function itemsOf(json: string): Item[] {
    const stack: { key: string | number; list: boolean }[] = []
    let isKey = false
    return (json.match(TOKEN) ?? []).map((token) => {
        const path = stack.map(({ key }) => key)
        const top = stack.at(-1)
        if (token === '{' || token === '[') {
            stack.push({ key: token === '[' ? 0 : '', list: token === '[' })
            isKey = token === '{'
        } else if (token === '}' || token === ']') {
            stack.pop()
            isKey = false
        } else if (token === ',' && top !== undefined) {
            if (top.list && typeof top.key === 'number') top.key += 1
            isKey = !top.list
        } else if (token === ':') {
            isKey = false
        } else if (isKey && top !== undefined && token.startsWith('"')) {
            top.key = String(JSON.parse(token))
            return { path: [...path, '(name)'], token }
        }
        return { path, token }
    })
}

function member(value: unknown, key: string | number): unknown {
    return typeof value === 'object' && value !== null
        ? (value as Readonly<Record<string, unknown>>)[String(key)]
        : undefined
}

/**
 * Compares two canvases and gives the texts that can differ.
 * `undefined` when one of the two cannot be read.
 */
export function compareCanvases({ report }: Pair, source: string, result: string): CanvasText[] {
    let read: unknown
    try {
        read = JSON.parse(source)
        JSON.parse(result)
    } catch {
        report.refuse('canvas', 'the canvas', 'The source or the result is no JSON.')
        return []
    }
    const before = itemsOf(source)
    const after = itemsOf(result)
    const texts: CanvasText[] = []
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
        const one = before[index]
        const two = after[index]
        const [list, at, name, more] = one?.path ?? []
        const element = member(member(read, list ?? ''), at ?? '')
        const id = member(element, 'id')
        const where = `${list === 'edges' ? 'edge' : 'node'} ${shown(typeof id === 'string' ? id : String(at ?? ''))}`
        const kind = name === 'text' || name === 'label' ? name : undefined
        const canChange =
            more === undefined &&
            ((list === 'nodes' &&
                ((kind === 'text' && member(element, 'type') === 'text') ||
                    (kind === 'label' && member(element, 'type') === 'group'))) ||
                (list === 'edges' && kind === 'label'))
        const isText = one?.token.startsWith('"') === true && two?.token.startsWith('"') === true
        if (canChange && isText) {
            const values = [one, two].map(({ token }) => String(JSON.parse(token)))
            texts.push({ kind, where, source: values[0] ?? '', result: values[1] ?? '' })
            continue
        }
        if (one?.token === two?.token) continue
        report.refuse(
            'canvas',
            `${where}, ${shown(String(name ?? ''))}`,
            `The value ${shown(one?.token ?? 'nothing')} became ${shown(two?.token ?? 'nothing')}.`
        )
        // After another sign the two texts are no longer side by side.
        if (!isText && !(/^[-\d]/u.test(one?.token ?? '') && /^[-\d]/u.test(two?.token ?? '')))
            break
    }
    return texts
}
