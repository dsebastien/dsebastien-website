import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { FIXTURE_VAULT } from '@dsebastien-website/testing'
import { NOTE_PROPERTY_KEY, withHeaderBlock, type HeaderFacts } from './header-block.ts'
import { readProperties } from './note-properties.ts'

// The header block of the Markdown form of a note (AGENT-02, issue 274): one
// YAML front matter, the map `note` of the site first, then the properties of
// the note as they are. The notes are invented: the fixture vault, or a text
// of the test.

const BARREL = '10 Garden/Rain barrel.md'
const BARREL_URL = 'https://notes.dsebastien.net/10+Garden/Rain+barrel'

const barrel = async (): Promise<string> => await Bun.file(join(FIXTURE_VAULT, BARREL)).text()

const facts = (more: Partial<HeaderFacts> = {}): HeaderFacts => ({
    title: 'Rain barrel',
    url: BARREL_URL,
    type: 'permanent-notes',
    contentClass: 'own',
    ...more
})

describe('the header block of a note of each class', () => {
    test('own text: CC BY-NC-SA 4.0 with the address of the license', async () => {
        const form = withHeaderBlock(await barrel(), facts())
        expect(
            form.startsWith(
                [
                    '---',
                    'note:',
                    '  title: Rain barrel',
                    `  url: ${BARREL_URL}`,
                    '  author: Sébastien Dubois',
                    '  type: permanent-notes',
                    '  license: CC-BY-NC-SA-4.0',
                    '  license_url: https://creativecommons.org/licenses/by-nc-sa/4.0/',
                    '  content_class: own',
                    'tags:',
                    '  - type/note',
                    ''
                ].join('\n')
            )
        ).toBe(true)
    })

    test('third-party: no license from the author, and no address of a license', async () => {
        const form = withHeaderBlock(await barrel(), facts({ contentClass: 'third-party' }))
        expect(
            form.startsWith(
                [
                    '---',
                    'note:',
                    '  title: Rain barrel',
                    `  url: ${BARREL_URL}`,
                    '  author: Sébastien Dubois',
                    '  type: permanent-notes',
                    '  license: none',
                    '  content_class: third-party',
                    'tags:',
                    ''
                ].join('\n')
            )
        ).toBe(true)
    })

    test('keeps every byte of the note after its first line', async () => {
        const text = await barrel()
        const form = withHeaderBlock(text, facts())
        expect(form.endsWith(text.slice('---\n'.length))).toBe(true)
        expect(form.match(/^---$/gmu)?.length).toBe(text.match(/^---$/gmu)?.length)
    })

    test('reads as the properties of the note with the map note first', async () => {
        const text = await barrel()
        const properties = readProperties(withHeaderBlock(text, facts()))
        expect(Object.keys(properties)).toEqual(['note', ...Object.keys(readProperties(text))])
        expect(properties).toMatchObject(readProperties(text))
    })
})

describe('the header block of other texts', () => {
    test('gives a note with no properties a block, before its text as it is', () => {
        const text = '# Loose\n\nA note with no properties.\n'
        expect(withHeaderBlock(text, facts({ title: 'Loose', url: 'https://x.test/Loose' }))).toBe(
            [
                '---',
                'note:',
                '  title: Loose',
                '  url: https://x.test/Loose',
                '  author: Sébastien Dubois',
                '  type: permanent-notes',
                '  license: CC-BY-NC-SA-4.0',
                '  license_url: https://creativecommons.org/licenses/by-nc-sa/4.0/',
                '  content_class: own',
                '---',
                text
            ].join('\n')
        )
    })

    test('has no type for a note or a canvas with none', () => {
        const { type: _type, ...rest } = facts()
        const form = withHeaderBlock('# Board\n', rest)
        expect(form).not.toContain('type:')
        expect(readProperties(form)['note']).toEqual({
            title: 'Rain barrel',
            url: BARREL_URL,
            author: 'Sébastien Dubois',
            license: 'CC-BY-NC-SA-4.0',
            license_url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
            content_class: 'own'
        })
    })

    test.each([
        ['a colon', 'Water: a guide'],
        ['a hash', '#1 barrel'],
        ['a bracket', '[draft] barrel'],
        ['quotes', 'The "best" barrel'],
        ['a number', '2031'],
        ['a word of YAML', 'null']
    ])('keeps a title with %s as its text', (_name, title) => {
        const form = withHeaderBlock('Text.\n', facts({ title }))
        expect((readProperties(form)['note'] as Record<string, unknown>)['title']).toBe(title)
    })
})

describe('a note that holds a property note', () => {
    test(`keeps its value under ${NOTE_PROPERTY_KEY}, and every other byte`, () => {
        const text = '---\ntags:\n  - a\nnote: |\n  Its own note.\nrating: 3\n---\nBody.\n'
        const form = withHeaderBlock(text, facts())
        expect(NOTE_PROPERTY_KEY).toBe('note_property')
        expect(
            form.endsWith(
                'tags:\n  - a\nnote_property: |\n  Its own note.\nrating: 3\n---\nBody.\n'
            )
        ).toBe(true)
        const properties = readProperties(form)
        expect(properties['note_property']).toBe('Its own note.\n')
        expect(properties['note']).toMatchObject({ title: 'Rain barrel' })
    })

    test('in quotes too', () => {
        const form = withHeaderBlock(`---\n"note": [1, 2]\n'other': x\n---\n`, facts())
        expect(form.endsWith(`note_property: [1, 2]\n'other': x\n---\n`)).toBe(true)
        expect(readProperties(form)['note_property']).toEqual([1, 2])
    })

    test('leaves a note key inside another property and in the text', () => {
        const text = '---\nsource:\n  note: kept\n---\nnote: text\n'
        const form = withHeaderBlock(text, facts())
        expect(form.endsWith(text.slice('---\n'.length))).toBe(true)
        expect(readProperties(form)['source']).toEqual({ note: 'kept' })
    })
})

describe('properties in the flow form of YAML', () => {
    test('get the map note as their first key', () => {
        const form = withHeaderBlock('---\n{ "tags": ["a"], "note": 1 }\n---\nBody.\n', facts())
        const properties = readProperties(form)
        expect(Object.keys(properties)).toEqual(['note', 'tags', 'note_property'])
        expect(properties['note']).toMatchObject({ title: 'Rain barrel', content_class: 'own' })
        expect(properties['note_property']).toBe(1)
        expect(form.endsWith('\n---\nBody.\n')).toBe(true)
    })
})
