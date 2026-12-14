import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { fingerprintTextOf, sourceOf, STATE_PROPERTY } from './clean.ts'
import {
    aliasesOf,
    hasFlowProperties,
    namesInProperties,
    readProperties,
    removeProperty,
    setProperty
} from './frontmatter.ts'
import { IGNORE_PROPERTY } from './guards.ts'

// The rules for the properties of a note (documentation/Canonical Form.md).
// The Rust implementation reads the same cases (`cli/src/frontmatter.rs`), so
// both must give the result that the file states.
const CASES = fileURLToPath(
    new URL('../../../../fixtures/canonical/properties.json', import.meta.url)
)

interface Cases {
    ignored: { name: string; note: string; excluded: boolean }[]
    source: { name: string; note: string; source: string }[]
    state: { name: string; note: string; result: string }[]
    removed: { name: string; note: string; result: string }[]
    flow: { name: string; note: string; flow: boolean }[]
    aliases: { name: string; note: string; aliases: string[]; reserved: string[] }[]
    fingerprint: { name: string; note: string; ignored: string[]; text: string }[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const cases = (await Bun.file(CASES).json()) as Cases

describe('ignore property of a note', () => {
    test.each(cases.ignored.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(namesInProperties(entry.note, IGNORE_PROPERTY)).toBe(entry.excluded)
    })
})

// The tool never writes the state property into properties in the flow form
// of YAML (`{ }`, `[ ]`): a new line below such a line is not valid YAML.
describe('flow form of the properties', () => {
    test.each(cases.flow.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(hasFlowProperties(entry.note)).toBe(entry.flow)
    })
})

// The aliases of a note, from its source (section "The aliases of a note").
describe('aliases of a note', () => {
    test.each(cases.aliases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(aliasesOf(sourceOf(entry.note))).toEqual({
            aliases: entry.aliases,
            reserved: entry.reserved
        })
    })
})

// The text that the fingerprint of a note is the hash of (decision R108).
describe('fingerprint of a note', () => {
    test.each(cases.fingerprint.map((entry) => [entry.name, entry] as const))(
        '%s',
        (_name, entry) => {
            expect(fingerprintTextOf(entry.note, entry.ignored)).toBe(entry.text)
        }
    )

    test('with no property to leave out, the text of the fingerprint is the source', () => {
        for (const entry of cases.source) {
            expect(fingerprintTextOf(entry.note, [])).toBe(entry.source)
        }
    })
})

describe('source of a note', () => {
    test.each(cases.source.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(sourceOf(entry.note)).toBe(entry.source)
    })
})

describe('state property of a note', () => {
    test.each(cases.state.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(setProperty(entry.note, STATE_PROPERTY, 'true')).toBe(entry.result)
    })

    test.each(cases.removed.map((entry) => [entry.name, entry] as const))(
        'removed: %s',
        (_name, entry) => {
            expect(removeProperty(entry.note, STATE_PROPERTY)).toBe(entry.result)
        }
    )

    // A correction of the property must never make a note "changed" (PUB-14).
    test.each(cases.source.map((entry) => [entry.name, entry] as const))(
        'the source is the same after the property is set: %s',
        (_name, entry) => {
            expect(sourceOf(setProperty(entry.note, STATE_PROPERTY, 'true'))).toBe(entry.source)
        }
    )

    test('the shared file has cases of each kind', () => {
        expect(cases.removed.length).toBeGreaterThan(10)
        expect(cases.ignored.length).toBeGreaterThan(20)
        expect(cases.source.length).toBeGreaterThan(10)
        expect(cases.state.length).toBeGreaterThan(10)
        expect(cases.flow.length).toBeGreaterThan(10)
        expect(cases.aliases.length).toBeGreaterThan(20)
        expect(cases.fingerprint.length).toBeGreaterThan(10)
    })
})

// The reader of the properties for the changes of a note in the publication
// center (issue 213): a reader only, with no Rust twin, as it writes nothing.
describe('the properties of a note, read per key (issue 213)', () => {
    test('gives each key with its value, the lines under it included, and the text around', () => {
        const text = [
            '---',
            'title: Frost',
            '"quoted key": a value',
            'tags:',
            '  - garden',
            '  - frost',
            'url: https://notes.example/a:b',
            '---',
            'Body.',
            ''
        ].join('\n')
        const read = readProperties(text)
        expect(read.entries).toEqual([
            { key: 'title', value: 'Frost' },
            { key: 'quoted key', value: 'a value' },
            { key: 'tags', value: '  - garden\n  - frost' },
            { key: 'url', value: 'https://notes.example/a:b' }
        ])
        expect(read.head).toBe(text.slice(0, -'Body.\n'.length))
        expect(read.body).toBe('Body.\n')
    })

    test('a text with no closed properties is all body', () => {
        for (const text of ['Body.\n', '---\ntitle: Open\nBody.\n', '']) {
            expect(readProperties(text)).toEqual({ head: '', body: text, entries: [] })
        }
    })

    test('a line that names no key belongs to the key above it, else it is its own entry', () => {
        const read = readProperties('---\nodd line\ntitle: A\n# a comment\n---\n')
        expect(read.entries).toEqual([
            { key: 'odd line', value: '' },
            { key: 'title', value: 'A\n# a comment' }
        ])
        expect(read.body).toBe('')
    })
})
