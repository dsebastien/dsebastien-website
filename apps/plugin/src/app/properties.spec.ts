import { describe, expect, test } from 'bun:test'
import { excludedByProperties, propertiesProblem } from './properties.ts'

// The properties of a note that the site cannot read (issue 224): the check
// of the lists reads them with the strict reader of the build, and says in
// plain words what to fix.

describe('the properties that the site cannot read', () => {
    test('a key written two times names its line and its key', () => {
        const text = '---\ntags: garden\ntitle: Frost\ntags: soil\n---\nThe text.\n'
        expect(propertiesProblem(text)).toBe(
            'The properties cannot be read: line 4 has a second `tags`.'
        )
    })

    test('properties that are no valid list of keys name their line', () => {
        const text = '---\ntitle: Frost\n  bad: [indent\n---\nThe text.\n'
        expect(propertiesProblem(text)).toMatch(/^The properties cannot be read: line \d+ /u)
    })

    test('valid properties, no properties, and Windows line ends give no problem', () => {
        expect(
            propertiesProblem('---\ntags: [garden, soil]\ncreated: 2031-03-04\n---\nText\n')
        ).toBe(undefined)
        expect(propertiesProblem('No properties here.\n')).toBeUndefined()
        expect(propertiesProblem('---\r\ntitle: Frost\r\n---\r\nText\r\n')).toBeUndefined()
        expect(propertiesProblem('\uFEFF---\ntitle: Frost\n---\n')).toBeUndefined()
    })

    test('the message names no internal term', () => {
        const message = propertiesProblem('---\na: 1\na: 2\n---\n') ?? ''
        expect(message).not.toMatch(/yaml|frontmatter|parse|DUPLICATE|map keys/iu)
    })
})

describe('where the properties are', () => {
    test('only a block at the start of the note is read: two rules in the text are no properties', () => {
        expect(propertiesProblem('Text\n---\na: 1\na: 2\n---\n')).toBeUndefined()
        expect(propertiesProblem('---\n---\nText\n')).toBeUndefined()
    })

    // The build reads a block that blank lines come before (the reader of
    // Astro, `extractFrontmatter`), so the check reads it too (issue 224).
    test('a block after blank lines is read as the build reads it, with the line of the note', () => {
        expect(propertiesProblem('\n\n---\na: 1\na: 2\n---\nText\n')).toBe(
            'The properties cannot be read: line 5 has a second `a`.'
        )
        expect(propertiesProblem(' \t\n---\na: 1\na: 2\n---\n')).toBe(
            'The properties cannot be read: line 4 has a second `a`.'
        )
        expect(propertiesProblem('  ---\na: 1\na: 2\n---\n')).toBeUndefined()
    })
})

describe('the exclusion of a note by its properties (issue 225)', () => {
    test('the key publish_ignore excludes the note, in any letter case, unless its value is false', () => {
        expect(excludedByProperties({ publish_ignore: true })).toBe(true)
        expect(excludedByProperties({ Publish_Ignore: 'yes' })).toBe(true)
        expect(excludedByProperties({ publish_ignore: false })).toBe(false)
        expect(excludedByProperties({ publish_ignore: 'false' })).toBe(false)
        expect(excludedByProperties({ title: 'A' })).toBe(false)
        expect(excludedByProperties(undefined)).toBe(false)
    })
})
