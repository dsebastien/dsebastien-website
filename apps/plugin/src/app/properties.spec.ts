import { describe, expect, test } from 'bun:test'
import { propertiesProblem } from './properties.ts'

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
})
