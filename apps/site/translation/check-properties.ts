import { isDeepStrictEqual } from 'node:util'
import { isScalar, parseDocument } from 'yaml'
import { readProperties, YAML_OPTIONS } from '../src/note-properties.ts'
import { childrenOf, shown, Text, type Pair } from './check-tree.ts'
import { compareLeaf } from './check-leaf.ts'

// The properties of a translated note (point 1 of the contract). Each property
// is read as the bytes of its lines, so the order, the comments and the way
// that a value is written are compared too. A second look reads the whole list
// with the reader of the site.

/** The properties whose value is a text that is translated. */
const TEXTS: ReadonlySet<string> = new Set([
    'title',
    'subtitle',
    'description',
    'tagline',
    'excerpt'
])

/** One property: its name and its bytes, with the comments and the empty lines after it. */
interface Entry {
    readonly key: string
    readonly raw: string
    readonly line: number
}

interface Properties {
    /** What stands before the first property. */
    readonly head: string
    readonly entries: readonly Entry[]
}

/** The block of the properties at the start of a note, and the text after it. */
export function splitNote(note: string): { properties: string | undefined; body: string } {
    const found = /^---[ \t]*\n([\s\S]*?\n)?---[ \t]*(?:\n|$)/u.exec(note)
    return found === null
        ? { properties: undefined, body: note }
        : { properties: found[1] ?? '', body: note.slice(found[0].length) }
}

function entriesOf(properties: string): Properties {
    const entries: { key: string; raw: string; line: number }[] = []
    let head = ''
    properties.split(/(?<=\n)/u).forEach((line, index) => {
        const key = /^("[^"]*"|'[^']*'|[^\s#\-:][^:\n]*?|[^\s#:][^:\n]*?)\s*:(?=\s|$)/u.exec(
            line
        )?.[1]
        const last = entries.at(-1)
        if (key !== undefined && !/^-\s/u.test(line)) {
            entries.push({ key: key.replaceAll(/^["']|["']$/gu, ''), raw: line, line: index + 2 })
        } else if (last !== undefined) {
            last.raw += line
        } else {
            head += line
        }
    })
    return { head, entries }
}

/** The value of a property that is one text, a number or nothing. `error`: it cannot be read. `other`: a list or a map. */
type Value =
    | { readonly kind: 'text'; readonly text: string; readonly comment: string }
    | { readonly kind: 'error' | 'other' }

/** A single value as a text: a number as its digits, nothing as an empty text. */
function textOf(value: unknown): string {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : ''
}

function valueOf(entry: Entry): Value {
    const document = parseDocument(entry.raw, YAML_OPTIONS)
    if (document.errors.length > 0) return { kind: 'error' }
    const value: unknown = document.get(entry.key, true)
    if (value === undefined || value === null) return { kind: 'text', text: '', comment: '' }
    if (!isScalar(value)) return { kind: 'other' }
    return {
        kind: 'text',
        text: textOf(value.value),
        comment: value.comment ?? ''
    }
}

/** Compares two texts that are no note: the value of a property, a label of a canvas. */
export function compareValues(
    pair: Pair,
    source: string,
    result: string,
    where: string,
    title: boolean
): void {
    const texts = { source: new Text(source), result: new Text(result) }
    compareLeaf({ ...pair, ...texts }, texts.source.tree, texts.result.tree, { where, title })
}

/** True when the note has a heading of level 1 of its own. */
function hasMainHeading(text: Text): boolean {
    return childrenOf(text.tree).some((node) => node.type === 'heading' && node['depth'] === 1)
}

/**
 * Compares the properties of two notes. Returns false when the result has
 * none: its properties are then text, and no block has its place.
 */
export function compareProperties(pair: Pair): boolean {
    const { report, source, result, to } = pair
    const before = splitNote(source.raw).properties
    const after = splitNote(result.raw).properties
    const refuse = (where: string, message: string): void => {
        report.refuse('properties', where, message)
    }
    if (after === undefined) {
        refuse('the properties', 'The result has no properties, so no language.')
        return before === undefined
    }
    const one = entriesOf(before ?? '')
    const two = entriesOf(after)
    if (one.head !== two.head) {
        refuse(
            'the properties',
            `The start of the properties changed: ${shown(one.head)} became ${shown(two.head)}.`
        )
    }
    const keys = one.entries.map(({ key }) => key)
    const expected = [...keys]
    if (!keys.includes('title') && !hasMainHeading(source)) {
        // It goes before the language, which is the last one or has its place.
        const at = expected.indexOf('language')
        expected.splice(at === -1 ? expected.length : at, 0, 'title')
    }
    if (!keys.includes('language')) expected.push('language')
    const found = two.entries.map(({ key }) => key)
    if (found.join('\n') !== expected.join('\n')) {
        const missing = expected.filter((key) => !found.includes(key))
        const added = found.filter((key) => !expected.includes(key))
        refuse(
            'the properties',
            missing.length === 0 && added.length === 0
                ? `The properties have another order: ${shown(found.join(', '))} for ${shown(expected.join(', '))}.`
                : `The properties differ: missing ${shown(missing.join(', '))}, added ${shown(added.join(', '))}.`
        )
    }
    for (const entry of two.entries) {
        const original = one.entries.find(({ key }) => key === entry.key)
        const where = `property ${shown(entry.key)}, ${original === undefined ? '' : `source line ${String(original.line)}, `}result line ${String(entry.line)}`
        if (entry.key === 'language') {
            const value = valueOf(entry)
            if (value.kind !== 'text' || value.text !== to) {
                refuse(where, `The language is ${shown(entry.raw.trim())} and not ${shown(to)}.`)
            }
            continue
        }
        if (!TEXTS.has(entry.key)) {
            if (original !== undefined && original.raw.trimEnd() !== entry.raw.trimEnd()) {
                refuse(
                    where,
                    `The property ${shown(original.raw.trimEnd())} became ${shown(entry.raw.trimEnd())}.`
                )
            }
            continue
        }
        const value = valueOf(entry)
        if (original === undefined) {
            if (value.kind !== 'text' || value.text.trim() === '') {
                refuse(where, 'The added title is empty or cannot be read.')
            }
            continue
        }
        if (original.raw === entry.raw && valueOf(original).kind !== 'text') continue
        const sourceValue = valueOf(original)
        if (value.kind !== 'text' || sourceValue.kind !== 'text') {
            refuse(
                where,
                `The property ${shown(original.raw.trimEnd())} became ${shown(entry.raw.trimEnd())}, which is no text.`
            )
            continue
        }
        if ((sourceValue.text.trim() === '') !== (value.text.trim() === '')) {
            refuse(
                where,
                `The value of the property changed from ${shown(sourceValue.text)} to ${shown(value.text)}.`
            )
            continue
        }
        if (sourceValue.comment !== value.comment) {
            refuse(
                where,
                `The comment of the property changed from ${shown(sourceValue.comment)} to ${shown(value.comment)}.`
            )
        }
        if (value.text.trim() === '') continue
        compareValues(
            pair,
            sourceValue.text,
            value.text,
            where,
            entry.key === 'title' || entry.key === 'subtitle'
        )
    }
    compareRead(pair)
    return true
}

function written(value: unknown): string {
    return value === undefined ? 'nothing' : JSON.stringify(value)
}

/** The second look: the lists as the site reads them, without the texts. */
function compareRead({ source, result, report }: Pair): void {
    const read = (note: string): Record<string, unknown> | undefined => {
        try {
            return { ...readProperties(note) }
        } catch {
            return undefined
        }
    }
    const before = read(source.raw)
    const after = read(result.raw)
    if (before === undefined) return
    if (after === undefined) {
        report.refuse(
            'properties',
            'the properties',
            'The site cannot read the properties of the result.'
        )
        return
    }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (key === 'language') continue
        if (TEXTS.has(key)) {
            if (
                key in before &&
                typeof after[key] !== typeof before[key] &&
                typeof after[key] !== 'string'
            ) {
                report.refuse(
                    'properties',
                    `property ${shown(key)}`,
                    'The value is no text any more.'
                )
            }
            continue
        }
        if (isDeepStrictEqual(before[key], after[key]) || report.refused('properties')) continue
        report.refuse(
            'properties',
            `property ${shown(key)}`,
            `The value changed from ${shown(written(before[key]))} to ${shown(written(after[key]))}.`
        )
    }
}
