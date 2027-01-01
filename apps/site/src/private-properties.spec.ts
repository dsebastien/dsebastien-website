import { describe, expect, test } from 'bun:test'
import { linkPathsOf } from '../../plugin/src/publishing/links.ts'
import { PrivatePropertiesError, readProperties } from './note-properties.ts'
import { publicTextOf, withLinkedAttachments } from './private-properties.ts'

// The public text of a cleaned note (issue 6, R217, business rule 14): the
// text without its private properties. Every case compares the whole text, in
// four forms: as it is, with Windows line ends, after a byte order mark, and
// without its last line end. Every person and every game here is invented.

const KEYS = ['lent_to', 'pledged_via']

/** The text of a note below its properties: it names a private key, and it holds `---` lines. */
const BODY = [
    '',
    '# Beehive',
    '',
    'The key lent_to is a word of this text.',
    '',
    '```yaml',
    '---',
    'lent_to: a line in a block of code',
    '---',
    '```',
    '',
    'lent_to: a line of the text',
    '',
    '---',
    '',
    'The end.'
]

function publicText(text: string): string {
    return publicTextOf(text, KEYS)
}

/** A note with these lines as its properties. */
function note(properties: readonly string[], body: readonly string[] = BODY): string {
    return [...['---', ...properties, '---'], ...body, ''].join('\n')
}

/** The forms of a text and of the text that is expected of it. */
function formsOf(before: string, after: string): [name: string, before: string, after: string][] {
    const windows = (text: string): string => text.replaceAll('\n', '\r\n')
    return [
        ['as it is', before, after],
        ['with Windows line ends', windows(before), windows(after)],
        ['after a byte order mark', `\uFEFF${before}`, `\uFEFF${after}`],
        ['with no last line end', before.replace(/\n$/u, ''), after.replace(/\n$/u, '')]
    ]
}

/** Checks the whole public text of a note in each of its forms. */
function check(before: string, after: string): void {
    for (const [form, given, wanted] of formsOf(before, after)) {
        expect(publicText(given), form).toBe(wanted)
    }
}

type Case = readonly [name: string, before: readonly string[], after: readonly string[]]

/** One test for each case: the properties of a note, and the properties that are left. */
function cases(list: readonly Case[]): void {
    for (const [name, before, after] of list) {
        test(name, () => {
            check(note(before), note(after))
        })
    }
}

/** The refusal of a text: its message quotes nothing of the note. */
function refusalOf(text: string): string {
    try {
        publicText(text)
    } catch (error) {
        expect(error).toBeInstanceOf(PrivatePropertiesError)
        return (error as Error).message
    }
    throw new Error('the text was not refused')
}

describe('a note that names no private property', () => {
    test('comes back as the same text, also when its properties cannot be read', () => {
        for (const text of [
            '',
            'Text.\n',
            note(['title: Beehive', 'tags: [a, b]']),
            note(['a: [one']),
            note(['a: 1', 'a: 2']),
            note(['"\\UFFFFFFFF": 1']),
            note([]),
            '---\n---\n---\nText\n',
            '---\ntitle: never closed\n',
            '+++\ntitle = "x"\n+++\n\nText.\n'
        ]) {
            for (const [form, given] of formsOf(text, text)) {
                expect(publicText(given), form).toBe(given)
            }
        }
    })

    cases(
        (
            [
                ['a key that only starts the same', ['lent_to_date: 2031-01-02', 'lent_too: x']],
                ['a key that only ends the same', ['not_lent_to: Ada', 'un-lent_to: Bo']],
                [
                    'a key with one more letter of any script',
                    ['élent_to: Ada', 'lent_toé: Bo', 'lent_to-é: x']
                ],
                [
                    'a key with a hyphen or a space in place of the line',
                    ['lent-to: a', 'lent to: b']
                ],
                ['the key as the value of another property', ['ask: lent_to', 'b: "lent_to: Ada"']],
                [
                    'the key in a list of texts',
                    ['words: [lent_to, "pledged_via"]', 'w:', '- lent_to']
                ],
                [
                    'the key at the start of a line of block text',
                    [
                        'summary: |',
                        '  lent_to: x',
                        '  # pledged_via: y',
                        'folded: >-',
                        '  lent_to: x'
                    ]
                ],
                [
                    'the key inside text of several lines',
                    ['quoted: "one', '  lent_to: two"', 'b: 1']
                ],
                [
                    'a comment that names a longer name',
                    [
                        '# lent_to_date: x',
                        '# lent_to-é: x',
                        '# lent_toé: x',
                        '# élent_to: x',
                        'a: 1'
                    ]
                ]
            ] as const
        ).map(([name, lines]) => [name, lines, lines])
    )
})

describe('a private property leaves with its own lines, and every other line stays', () => {
    cases([
        [
            'a text',
            ['title: Beehive', 'lent_to: Ada Quill', 'rating: 8'],
            ['title: Beehive', 'rating: 8']
        ],
        [
            'a text in double quotes',
            ['a: 1', 'lent_to: "Ada: \\"Quill\\" # x"', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['a text in single quotes', ['a: 1', "lent_to: 'Ada''s'", 'b: 2'], ['a: 1', 'b: 2']],
        ['a wikilink', ['a: 1', 'lent_to: "[[Ada Quill]]"', 'b: 2'], ['a: 1', 'b: 2']],
        ['a wikilink with no quotes', ['a: 1', 'lent_to: [[Ada Quill]]', 'b: 2'], ['a: 1', 'b: 2']],
        ['no value', ['a: 1', 'lent_to:', 'pledged_via: ', 'b: 2'], ['a: 1', 'b: 2']],
        [
            'a list at column 0',
            ['a: 1', 'lent_to:', '- Ada', '- "[[Bo]]"', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a list that is indented',
            ['a: 1', 'lent_to:', '  - Ada', '  - Bo', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['a flow list', ['a: 1', 'lent_to: [Ada, "Bo, C"]', 'b: 2'], ['a: 1', 'b: 2']],
        [
            'a flow list on several lines',
            ['a: 1', 'lent_to: [', '  Ada,', '  Bo', '  ]', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['a map', ['a: 1', 'lent_to:', '  name: Ada', '  since: 2031', 'b: 2'], ['a: 1', 'b: 2']],
        [
            'block text with lines that look like properties and comments',
            ['a: 1', 'lent_to: |', '  tags: x', '  # x', '', '  - y', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'folded text',
            ['a: 1', 'lent_to: >-', '    tags: x', '    # x', '  # a comment below it', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'plain text on several lines',
            ['a: 1', 'lent_to: Ada', '  Quill', '', '  and Bo', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'quoted text on several lines',
            ['a: 1', 'lent_to: "Ada', '  tags: x', '  # Bo"', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['single quoted text on several lines', ["lent_to: 'Ada", '', " b: 1'", 'b: 2'], ['b: 2']],
        ['the first property', ['lent_to: Ada', 'a: 1', 'b: 2'], ['a: 1', 'b: 2']],
        ['the last property', ['a: 1', 'b: 2', 'lent_to: Ada'], ['a: 1', 'b: 2']],
        ['the last property with a list', ['a: 1', 'pledged_via:', '  - Ada'], ['a: 1']],
        [
            'both keys next to each other',
            ['a: 1', 'lent_to: Ada', 'pledged_via:', '- Bo', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['both keys apart', ['pledged_via: Bo', 'a: 1', 'lent_to: Ada', 'b: 2'], ['a: 1', 'b: 2']],
        ['another case', ['a: 1', 'Lent_To: Ada', 'PLEDGED_VIA: Bo', 'b: 2'], ['a: 1', 'b: 2']],
        ['the same key in two cases', ['lent_to: Ada', 'a: 1', 'LENT_TO: Bo'], ['a: 1']],
        [
            'a key in quotes',
            ['a: 1', '"lent_to": Ada', "'pledged_via' : Bo", 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a key in double quotes with an escape',
            [
                '"lent\\u005fto": Ada',
                'a: 1',
                '"\\x6Cent_to2": x',
                '"\\U00000070ledged\\x5fvia": Bo'
            ],
            ['a: 1', '"\\x6Cent_to2": x']
        ],
        [
            'a key with spaces before its colon',
            ['a: 1', 'lent_to  : Ada', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a key with a sign or a space too many around it',
            [
                'lent_to:: Ada',
                '-lent_to: Ada',
                'a: 1',
                "lent_to': Ada",
                '\u200Blent_to: Ada',
                'pledged_via\u200B: Bo',
                '"lent_to ": Ada',
                'b: 2',
                "' [Pledged_Via]': Bo"
            ],
            ['a: 1', 'b: 2']
        ],
        [
            'a key in double quotes on two lines',
            ['a: 1', '? "lent_\\', '  to"', ': Ada', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a key that is written out',
            ['a: 1', '? lent_to', ': - Ada', '  - Bo', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        ['a key with a tag', ['a: 1', '!!str lent_to: !!str Ada', 'b: 2'], ['a: 1', 'b: 2']],
        [
            'properties that are all indented',
            ['  a: 1', '  lent_to:', '  - Ada', '  b: 2'],
            ['  a: 1', '  b: 2']
        ],
        [
            'the forms of the other properties',
            [
                "'a' :   1  # one",
                'b: [x,y ,  z]',
                'lent_to: Ada',
                'c: {p: 1,q: 2}',
                'd: >',
                '   text',
                '',
                "e: 'it''s'",
                'f: ~'
            ],
            [
                "'a' :   1  # one",
                'b: [x,y ,  z]',
                'c: {p: 1,q: 2}',
                'd: >',
                '   text',
                '',
                "e: 'it''s'",
                'f: ~'
            ]
        ]
    ])

    test('a property on the last line of a note that ends with its properties', () => {
        expect(publicText('---\na: 1\nlent_to: Ada\n---')).toBe('---\na: 1\n---')
        expect(publicText('---\na: 1\nlent_to: Ada\n--- \n')).toBe('---\na: 1\n--- \n')
    })

    test('a note whose line ends mix keeps each of them', () => {
        expect(publicText('---\r\na: 1\nlent_to: Ada\r\nb: 2\r\n---\nText\r\n')).toBe(
            '---\r\na: 1\nb: 2\r\n---\nText\r\n'
        )
    })

    test('properties below blank lines, where the site reads them too', () => {
        check('\n \n---\na: 1\nlent_to: Ada\n---\nText\n', '\n \n---\na: 1\n---\nText\n')
    })
})

describe('the comments and the blank lines of the properties', () => {
    cases([
        [
            'a comment on the line leaves',
            ['a: 1', 'lent_to: Ada # since May', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a comment on the line of no value leaves',
            ['a: 1', 'lent_to: # Ada', 'b: 2'],
            ['a: 1', 'b: 2']
        ],
        [
            'a comment inside the value leaves',
            ['lent_to: # x', '# y', '  - Ada', '# z', '', '  # Bo', '  - Cleo', '  # w', 'b: 2'],
            ['b: 2']
        ],
        [
            'an indented comment below the value leaves',
            ['lent_to: Ada', '', '  # since May', 'b: 2'],
            ['b: 2']
        ],
        ['an indented comment below no value leaves', ['lent_to:', '  # Ada', 'b: 2'], ['b: 2']],
        [
            'the comment above stays',
            ['a: 1', '# of the loans', 'lent_to: Ada', 'b: 2'],
            ['a: 1', '# of the loans', 'b: 2']
        ],
        [
            'the comment lines right below leave, at any indent',
            ['lent_to:', '- Bo', '# - Ada', '  # - Cleo', '# since May', 'b: 2'],
            ['b: 2']
        ],
        ['a comment right below no value leaves', ['lent_to:', '# Ada', 'b: 2'], ['b: 2']],
        [
            'the comment below a blank line stays',
            ['lent_to:', '- Ada', '# - Bo', '', '# of b', 'b: 2'],
            ['', '# of b', 'b: 2']
        ],
        [
            'the comments below a blank line stay, also with an indented one among them',
            ['lent_to: Ada', '', '# of b', '  # more of b', 'b: 1'],
            ['', '# of b', '  # more of b', 'b: 1']
        ],
        [
            'a comment right below the last property leaves, and one below a blank line stays',
            ['a: 1', 'lent_to: Ada', '# Bo', '', '# the end'],
            ['a: 1', '', '# the end']
        ],
        [
            'blank lines stay',
            ['a: 1', '', 'lent_to: Ada', '', '', 'b: 2', ''],
            ['a: 1', '', '', '', 'b: 2', '']
        ],
        [
            'a comment line that names a private key leaves, with the comment lines right below it',
            [
                '# lent_to:',
                '#   - Ada',
                '# - Bo',
                '',
                '# of a',
                'a: 1',
                '  # we "Lent_To": Bo',
                'b: 2',
                '#pledged_via'
            ],
            ['', '# of a', 'a: 1', 'b: 2']
        ],
        [
            'a comment that names a private key above its property',
            ['# of a', '', '# lent_to: old', 'lent_to: Ada', '', '# of b', 'b: 1'],
            ['# of a', '', '', '# of b', 'b: 1']
        ],
        [
            'a comment that names a private key with a sign too many',
            ['# -lent_to: Ada', '', '# un-lent_to: x', 'a: 1'],
            ['', '# un-lent_to: x', 'a: 1']
        ],
        [
            'a comment inside another property that names a private key leaves',
            [
                'tags:',
                '  - one',
                '  # lent_to: Ada',
                '  - two',
                'more: [',
                '  x,',
                '  # pledged_via',
                '  y ]'
            ],
            ['tags:', '  - one', '  - two', 'more: [', '  x,', '  y ]']
        ]
    ])
})

describe('properties of which nothing is left', () => {
    test('leave with their two lines', () => {
        check(note(['lent_to: Ada']), [...BODY, ''].join('\n'))
        check(note(['lent_to: Ada', '', 'pledged_via:', '- Bo', '']), [...BODY, ''].join('\n'))
        check(note(['# lent_to: Ada']), [...BODY, ''].join('\n'))
        check(note(['{ "lent_to": "Ada" }']), [...BODY, ''].join('\n'))
        check(note(['# lent_to', '{ "lent_to": "Ada" } # x']), [...BODY, ''].join('\n'))
        check('\n---\nlent_to: Ada\n---\nText\n', '\nText\n')
        expect(publicText('---\nlent_to: Ada\n---')).toBe('')
    })

    test('keep their two lines around a comment that stays', () => {
        check(note(['# of the loans', 'lent_to: Ada']), note(['# of the loans']))
    })

    test('keep their two lines when the text below would be read as properties', () => {
        for (const text of [
            '---\nrating: 8\n---\nText\n',
            '\n\n---\nText\n---\nMore\n',
            '---\nText\n----\nMore\n',
            '+++\nrating = 8\n+++\n\nText\n',
            '\uFEFF\uFEFF---\nText\n---\nMore\n'
        ]) {
            check(`---\nlent_to: Ada\n---\n${text}`, `---\n---\n${text}`)
            check(`---\nlent_to: Ada\n\n---\n${text}`, `---\n\n---\n${text}`)
        }
    })

    test('leave with their two lines when one line `---` of the text opens nothing', () => {
        check('---\nlent_to: Ada\n---\n---\n\nText\n', '---\n\nText\n')
        check('---\nlent_to: Ada\n---\nTitle\n---\nText\n', 'Title\n---\nText\n')
    })
})

/** One test for each case: the properties of a note, and the values that are left. Ada and Bo are private. */
function valueCases(
    list: readonly (readonly [
        name: string,
        before: readonly string[],
        values: Readonly<Record<string, unknown>>
    ])[]
): void {
    for (const [name, before, values] of list) {
        test(name, () => {
            const below = [...BODY, ''].join('\n')
            for (const [form, given, body] of formsOf(note(before), below)) {
                const open = publicText(given)
                const end = body.replace(/^\uFEFF/u, '')
                expect(readProperties(open), form).toEqual(values)
                expect(open.endsWith(`---${given.includes('\r') ? '\r' : ''}\n${end}`), form).toBe(
                    true
                )
                expect(open.slice(0, -end.length), form).not.toMatch(
                    /Ada|Bo|[Ll]ent|LENT|[Pp]ledged/u
                )
                expect(open.includes('\r') && /[^\r]\n/u.test(open), form).toBe(false)
            }
        })
    }
}

// These notes are rare: their properties are written again from their public
// values, so their form and their comments go. Each text is in double quotes.
describe('a private key that is no property at the top of the block form', () => {
    test('has the other properties written again', () => {
        check(
            note([
                "q: 'x' # of q",
                'loan:',
                '  lent_to: Ada',
                '  since: "2031-05-01"',
                'yes: "yes"',
                'isbn: "0306406152"',
                'version: 1.10',
                'tags: [a,b]'
            ]),
            note([
                'q: "x"',
                'loan:',
                '  since: "2031-05-01"',
                'yes: "yes"',
                'isbn: "0306406152"',
                'version: 1.1',
                'tags:',
                '  - "a"',
                '  - "b"'
            ])
        )
        check(note(['  a: 1', '  b: {Lent_To: Ada}']), note(['a: 1', 'b: {}']))
    })

    // A link that goes over two lines is no link for the reader of the attachments.
    test('has a long text written again on one line', () => {
        const long = `cover: "![[${'a long name '.repeat(20)}.png]]"`
        check(note(['loan: {lent_to: Ada}', long]), note(['loan: {}', long]))
    })

    valueCases([
        ['in the flow form', ['{ "lent_to": "Ada", "tags": [], "a": 1 }'], { tags: [], a: 1 }],
        [
            'in the flow form on several lines',
            ['{', '"a": 1, # x', '"lent_to": Ada,', '"b": 2', '}'],
            { a: 1, b: 2 }
        ],
        [
            'in the flow form, next to a key with no value on its line',
            ['{', 'lent_to: Ada, title,', 'b: 2', '}'],
            { title: null, b: 2 }
        ],
        ['in the flow form with an escape', ['{"a": 1, "lent\\u005fto": {"b": "Bo"}}'], { a: 1 }],
        ['in the flow form with no value', ['{a: 1, lent_to}'], { a: 1 }],
        ['alone in a map', ['a: 1', 'loan:', '  lent_to: Ada'], { a: 1, loan: {} }],
        ['in a flow map', ['loan: {LENT_TO: Ada, b: [x,y]}'], { loan: { b: ['x', 'y'] } }],
        [
            'as the first key and as a later key of an item of a list',
            ['copies:', '- lent_to: Ada', '  box: old', '- box: new', '  pledged_via:', '  - Bo'],
            { copies: [{ box: 'old' }, { box: 'new' }] }
        ],
        [
            'at every depth',
            [
                'a:',
                '  b:',
                '    lent_to: Ada # x',
                '    d:',
                '    - pledged_via: Bo',
                '      e: |',
                '        text',
                'f: 1'
            ],
            { a: { b: { d: [{ e: 'text\n' }] } }, f: 1 }
        ],
        ['in a merge key', ['a: { <<: { lent_to: Ada, c: 1 }, b: 2 }'], { a: { c: 1, b: 2 } }]
    ])
})

// The site reads no value of these, but the text of the properties holds them.
describe('a private key that no value of the properties shows', () => {
    valueCases([
        [
            'in a comment at the end of a line',
            ['title: x # lent_to: Ada', 'b: 1'],
            { title: 'x', b: 1 }
        ],
        [
            'in a comment at the end of a line, next to a private property',
            ['title: x # pledged_via Bo', 'lent_to: Ada', 'b: 1'],
            { title: 'x', b: 1 }
        ],
        [
            'in a merge key, behind a key of the map',
            ['x: { <<: { k: { lent_to: Ada } }, k: 1 }'],
            { x: { k: 1 } }
        ],
        ['in the first of two keys of one name', ['1: { lent_to: Ada }', '"1": z'], { 1: 'z' }],
        [
            'in a list below a key that is written out',
            ['? h', '- lent_to: Ada', 'b: 2'],
            { h: null, b: 2 }
        ]
    ])

    test('leaves also behind a lone carriage return in a comment', () => {
        check(note(['a: 1 # x\rlent_to: Ada', 'b: 2']), note(['a: 1', 'b: 2']))
    })

    test('leaves also when a public value names it', () => {
        check(note(['words: [lent_to] # lent_to: Ada']), note(['words:', '  - "lent_to"']))
        // An alias repeats the value, and the letter of an escape stands before the name.
        check(
            note(['a: &x lent_to', 'b: *x', 'c: 1 # lent_to: Ada']),
            note(['a: "lent_to"', 'b: "lent_to"', 'c: 1'])
        )
        check(note(['a: "x\\nlent_to"', 'c: 1 # lent_to: Ada']), note(['a: "x\\nlent_to"', 'c: 1']))
    })

    test('leaves also when a public value names it below a line that ends with a backslash', () => {
        const value = ['p: |', '  C:\\dir\\', '  lent_to']
        const written = 'p: "C:\\\\dir\\\\\\nlent_to\\n"'
        check(note([...value, 't: x # lent_to: Ada']), note([written, 't: "x"']))
        check(note([...value, '? h', '- lent_to: Ada']), note([written, 'h: null']))
    })

    test('is no reason to write public values that name it again', () => {
        const open = [
            'a: |',
            '  x',
            '  lent_to: y',
            'b: "x',
            '',
            '  pledged_via"',
            '# of c',
            'c: lent_to',
            'd: "\\\\ x\\nlent_to"'
        ]
        check(note([...open, 'lent_to: [Ada]']), note(open))
    })
})

describe('an anchor that a private property has a part in', () => {
    test('keeps the value of the other property', () => {
        const values = (lines: readonly string[]): unknown =>
            readProperties(publicText(note(lines)))
        expect(values(['lent_to: &who Cleo', 'by: *who', 'b: 1'])).toEqual({ by: 'Cleo', b: 1 })
        expect(values(['lent_to: [Ada, &two Cleo]', 'by: *two', 'to: *two'])).toEqual({
            by: 'Cleo',
            to: 'Cleo'
        })
        expect(values(['lent_to: &base', '  x: 1', '  y: 2', '<<: *base', 'z: 3'])).toEqual({
            x: 1,
            y: 2,
            z: 3
        })
        expect(values(['a: &who Cleo', 'lent_to: &who Ada', 'b: *who'])).toEqual({
            a: 'Cleo',
            b: 'Ada'
        })
        expect(values(['loan:', '  lent_to: &who Cleo', 'to: *who'])).toEqual({
            loan: {},
            to: 'Cleo'
        })
        expect(values(['name: &key lent_to', '*key : Ada'])).toEqual({ name: 'lent_to' })
    })

    test('brings no private key in through an alias or a merge key', () => {
        const lines = ['base: &base { lent_to: Ada, x: 1 }', '<<: *base', 'copy: *base']
        const open = publicText(note(lines))
        expect(readProperties(open)).toEqual({ base: { x: 1 }, x: 1, copy: { x: 1 } })
        expect(open).not.toMatch(/Ada/u)
    })

    test('leaves the other lines as they are when no other property uses it', () => {
        check(note(['lent_to: &who Ada', 'a: &x [1,2]', 'b: *x']), note(['a: &x [1,2]', 'b: *x']))
    })
})

// Almost every private property is one plain line, which leaves with no
// parser. An escape in another property sends a note to the parser: both ways
// give the same text, and each condition of the plain way has its case here.
describe('a private property on one plain line', () => {
    const ESCAPE = 'z: "\\\\"'

    cases([
        ['no value', ['a: 1', 'lent_to:', 'b: 2'], ['a: 1', 'b: 2']],
        ['no value but spaces', ['lent_to:  ', 'Pledged_Via: \t', 'b: 2'], ['b: 2']],
        ['a wikilink', ['a: 1', 'lent_to: "[[Ada Quill|A]]"  ', 'b: 2'], ['a: 1', 'b: 2']],
        [
            'single quotes',
            ['a: |', '  text', '', "lent_to: 'Ada: # \"'", 'b: 2'],
            ['a: |', '  text', '', 'b: 2']
        ],
        [
            'a plain text',
            ['lent_to: Élodie Quill, 2 weeks', 'b_c-d: 2', '# x'],
            ['b_c-d: 2', '# x']
        ],
        [
            'both, and an empty property above',
            ['a:', 'lent_to: Ada', 'pledged_via: Bo', 'b:'],
            ['a:', 'b:']
        ]
    ])

    for (const [name, lines] of [
        ['plain lines', ['a: [x,y]', 'lent_to: "[[Ada]]"', 'b:', '- 1', 'pledged_via:', 'c: 1']],
        [
            'the first and the last line',
            ['lent_to: Ada', 'a: 1 # x', '', '# y', 'b: 2', 'pledged_via: Bo']
        ],
        ['every line', ['lent_to: Ada', 'pledged_via: "Bo"']]
    ] as const) {
        test(`gives the same text as the parser: ${name}`, () => {
            const parsed = publicText(note([ESCAPE, ...lines])).replace(`${ESCAPE}\n`, '')
            const plain = publicText(note(lines))
            expect(plain).not.toMatch(/Ada|Bo|pledged/u)
            expect(plain === [...BODY, ''].join('\n') ? note([]) : plain).toBe(parsed)
        })
    }

    cases([
        ['an escape elsewhere', [ESCAPE, 'lent_to: Ada', '"pledged\\x5fvia": Bo'], [ESCAPE]],
        [
            'a line that starts a flow map',
            ['!!map', 'a: 1', 'lent_to: Ada', 'b: 1'],
            ['!!map', 'a: 1', 'b: 1']
        ],
        ['a name in another line', ['a: lent_to', 'lent_to: Ada', 'b: 1'], ['a: lent_to', 'b: 1']],
        [
            'a name that is indented',
            ['a: |', '  lent_to: x', 'lent_to: Ada', 'b: 1'],
            ['a: |', '  lent_to: x', 'b: 1']
        ],
        ['a quote inside double quotes', ['lent_to: "Ada\\""', 'b: 1'], ['b: 1']],
        ['a quote inside single quotes', ["lent_to: 'Ada''s'", 'b: 1'], ['b: 1']],
        ['quotes that close on a later line', ['lent_to: "Ada', '  Bo"', 'b: 1'], ['b: 1']],
        ['a plain text with a comment', ['lent_to: Ada # x', 'b: 1'], ['b: 1']],
        [
            'a value of an alias',
            ['a: &who Cleo', 'lent_to: *who', 'b: 1'],
            ['a: &who Cleo', 'b: 1']
        ],
        ['a value of an anchor', ['lent_to: &who Ada', 'b: 1'], ['b: 1']],
        ['a value of a list', ['lent_to: [Ada]', 'b: 1'], ['b: 1']],
        ['a list below it', ['lent_to:', '- Ada', 'b: 1'], ['b: 1']],
        ['an indented line below it', ['lent_to: Ada', '  Bo', 'b: 1'], ['b: 1']],
        ['a comment below it', ['lent_to: Ada', '# Bo', 'b: 1'], ['b: 1']],
        ['a blank line below it', ['lent_to: Ada', '', '  # x', 'b: 1'], ['b: 1']],
        ['a key in quotes below it', ['lent_to: Ada', '"b": 1'], ['"b": 1']]
    ])

    test('leaves also when another line cannot be read: the reader of the properties then refuses the note', () => {
        // Also with a value that starts with a star or another picture: no parser reads the note.
        const lines = [
            'lent_to: Ada',
            'a: 1',
            'pledged_via: \u2605\u2605\u2606',
            'a: 2',
            'lent_to: Bo'
        ]
        const open = publicText(note(lines))
        expect(open).toBe(note(['a: 1', 'a: 2']))
        expect(() => readProperties(open)).toThrow('unique')
    })
})

describe('a note that names a private property and that cannot be read', () => {
    test('is refused, with a message that quotes nothing of the note', () => {
        for (const [name, text] of Object.entries({
            'broken YAML': note(['a: [one', 'lent_to: [Ada Quill]']),
            'a key two times': note(['lent_to: Ada Quill', 'lent_to: Bo # x']),
            'another key two times': note(['a: 1', 'lent_to: # Ada Quill', 'a: 2']),
            'an alias with no anchor': note(['lent_to: [Ada Quill]', 'a: *none']),
            'a set': note(['a: !!set { lent_to, Ada Quill }']),
            'an alias in place of a key': note(['a: 1', '*lent_to: Ada Quill', 'b: 1']),
            'a map inside itself': note(['lent_to: [Ada Quill]', 'a: &a [*a]']),
            'a line that is no property': note(['a: 1', 'lent_to', 'Ada Quill']),
            'properties that are a list': note(['- lent_to: Ada Quill']),
            'properties that are a text': note(['lent_to = Ada Quill']),
            'a private key inside a key': note(['? { lent_to: Ada Quill }', ': 1']),
            'an alias of a map in place of a key': note([
                'base: &base { lent_to: Ada Quill }',
                '*base : 1'
            ]),
            'block text in place of properties': note(['|', 'lent_to: Ada Quill', 'b: 1']),
            'a set in place of properties': note(['!!set', 'lent_to:', 'Ada_Quill:']),
            'an anchor on a line of its own': note(['a: 1', '&x', 'lent_to: Ada Quill', 'b: 1']),
            'a pair in the value of a plain line': note(['lent_to: Ada: Quill', 'b: 1']),
            // Written again, the key would be a merge key: no property may change.
            'a key `<<` in quotes': note(['"<<": { a: 1 }', 'loan: { lent_to: Ada Quill }']),
            'a line `---` with more text': note(['a: 1', '---b: 2', 'lent_to: Ada Quill']),
            'a value that starts with `---`': note(['lent_to: |', '  x', '--- Ada Quill', 'b: 1']),
            'an opening line with more text': '--- lent_to: Ada Quill\n---\nText\n',
            'an opening line of four hyphens': '----\nlent_to: Ada Quill\n---\nText\n',
            'properties that a line `+++` closes': '---\nlent_to: Ada Quill\n+++\nText\n',
            'properties that are never closed': '---\na: 1\nlent_to: Ada Quill\n\nText\n',
            'properties that are never closed, with Windows line ends':
                '---\r\na: 1\r\nlent_to: Ada Quill\r\n\r\nText\r\n',
            'lines that end with a lone carriage return': '---\rlent_to: Ada Quill\r---\rText.\r',
            'an escape that is no letter': note(['"\\UFFFFFFFF": 1', 'lent_to: Ada Quill']),
            'properties after two byte order marks': `\uFEFF\uFEFF${note(['lent_to: Ada Quill'])}`,
            'a block between `+++` lines': '+++\nlent_to = "Ada Quill"\n+++\n\nText\n'
        })) {
            const message = refusalOf(text)
            expect(message, name).not.toMatch(/Ada|Quill|lent/iu)
        }
    })

    test('a block between `+++` lines that names no private key stays, also when the text names one', () => {
        const text = '+++\nrating = 8\n+++\n\nlent_to: a line of the text\n'
        check(text, text)
    })
})

describe('the public text of a note', () => {
    test('has the properties of the note without the private ones, and is its own public text', () => {
        const text = note([
            'a: 0x10',
            'lent_to: &w [Ada]',
            'when: 2031-03-09',
            'b: *w',
            'c: { d: { Lent_To: x } }'
        ])
        const open = publicText(text)
        expect(readProperties(open)).toEqual({
            a: 16,
            when: '2031-03-09',
            b: ['Ada'],
            c: { d: {} }
        })
        expect(publicText(open)).toBe(open)
    })

    test('takes any list of keys, and none leaves every note as it is', () => {
        const text = note(['a: 1', 'Storage.Place: shed', 'lent_to: Ada'])
        expect(publicTextOf(text, ['storage.place'])).toBe(note(['a: 1', 'lent_to: Ada']))
        expect(publicTextOf(text, ['storage_place'])).toBe(text)
        expect(publicTextOf(text, [])).toBe(text)
    })
})

/** A name of the list, the properties of a note that it hides, and the ones that it leaves. */
type NameCase = readonly [
    title: string,
    entry: string,
    hidden: readonly string[],
    open: readonly string[]
]

// A property is private when its name is a name of the list, in any letter
// case and in any Unicode form, also with signs around it. The signs of the
// name of the list are a part of it.
describe('the names of the list', () => {
    const caron = '\u030C'
    const nameCases: readonly NameCase[] = [
        [
            'in any letter case and Unicode form, for any script',
            'Pr\u00EAt\u00E9_\u00E0',
            [
                'PR\u00CAT\u00C9_\u00C0: Ada',
                'pre\u0302te\u0301_a\u0300: Ada',
                '"PRE\u0302TE\u0301_\\u00c0": Ada'
            ],
            ['prete_a: 1', 'pr\u00EAt\u00E9_: 2', 'pr\u00EAt\u00E9_\u00E0s: 3']
        ],
        [
            'that the list has with a letter and its accent apart',
            'pre\u0302te\u0301',
            ['Pr\u00EAt\u00E9: Ada', 'PRE\u0302TE\u0301:: Ada'],
            ['prete: 1']
        ],
        [
            'whose small letter is another number of letters',
            'J\u030Cam \u0130z',
            [`J${caron}AM \u0130Z: Ada`, '\u01F0am i\u0307z: Ada'],
            ['jam iz: 1']
        ],
        [
            'with a letter that has two small forms',
            '\u039F\u0394\u039F\u03A3',
            ['\u03BF\u03B4\u03BF\u03C2: Ada', '\u03BF\u03B4\u03BF\u03C3: Ada'],
            ['\u03BF\u03B4\u03BF: 1']
        ],
        [
            'with a space',
            'Lent to',
            [
                'lent to: Ada',
                '"LENT TO": [Ada]',
                "' lent to ' : Ada",
                '"lent\\ to": Ada',
                '"lent\\x20to:": Ada',
                '? "lent\n  to"\n: Ada',
                '? lent\n  to\n: Ada',
                '? "lent \\\n  to"\n: Ada'
            ],
            ['lent_to: 1', 'lent  to: 2', 'lentto: 3', 'silent to: 4', 'lent tom: 5']
        ],
        [
            'with a colon',
            'with: whom',
            ['"with: whom": Ada', "'With: Whom:': Ada", '? "with:\n  whom"\n: Ada'],
            ['with: 1', 'whom: 2', 'with:whom: 3']
        ],
        [
            'with a single quote',
            "friend's",
            ["friend's: Ada", "'friend''s': Ada", '"Friend\'s": Ada', '"friend\\x27s": Ada'],
            ['friends: 1', 'friend: 2', "friend''s: 3"]
        ],
        [
            'with double quotes, a slash and a backslash',
            'my "a/b\\c"',
            ['my "a/b\\c": Ada', '"my \\"a\\/b\\\\c\\"": Ada', '\'My "A/B\\C"\': Ada'],
            ['my ab\\c: 1', '"my \\"a/b\\"": 2']
        ],
        [
            'of signs only, which is no other sign',
            '\u2605',
            ['\u2605: Ada', '"\u2605 ": Ada', '"\\u2605": Ada'],
            ['\u2606: 1', '\u2605\u2605: 2', 'a\u2605: 3', '\u2605b: 4']
        ],
        [
            'with signs at its end, which are a part of it',
            'c++',
            ['c++: Ada', 'C++:: Ada', "'-c++': Ada"],
            ['c: 1', 'c#: 2', 'c+: 3', 'ac++: 4', 'c++b: 5']
        ],
        ['of one word, with any signs around it', 'c', ['c#: Ada', 'c++: Ada'], ['c_: 1', 'cc: 2']],
        [
            'that is a short word: it is in no longer word',
            'by',
            ['by: Ada', 'By:: Ada', '"\\nby": Ada', '? by\n: Ada'],
            ['baby: 1', 'ruby: "stand by me"', 'by_whom: 2', 'bye: by', '"\\x61by": 3']
        ],
        [
            'that YAML reads as no value',
            'null',
            ['null: Ada', 'NULL: [Ada]', '"null": Ada'],
            ['none: null', 'nulls: 1']
        ],
        ['that YAML reads as no value, in signs', '~', ['~: Ada', '"~": Ada'], ['a: 1']],
        ['that YAML reads as a truth value', 'True', ['true: Ada', '"TRUE": Ada'], ['a: true']],
        ['that is a number', '2031', ['2031: Ada', '"2031": [Ada]'], ['2030: 2031', '20310: 1']],
        ['that is a number in another form', '1.0', ['1.0: Ada', '"1.0": Ada'], ['1.01: 1']],
        ['of a part of each object', '__proto__', ['__proto__: Ada'], ['proto: 1']],
        ['of another part of each object', 'constructor', ['Constructor: [Ada]'], ['toString: 1']]
    ]
    const below = [...BODY, ''].join('\n')

    /** The public text of these properties, for a list of this name. */
    const shown = (entry: string, lines: readonly string[]): string =>
        publicTextOf(note(lines), [entry])

    for (const [title, entry, hidden, open] of nameCases) {
        test(`hide a property ${title}`, () => {
            const values = readProperties(note(open))
            expect(shown(entry, open)).toBe(note(open))
            for (const line of hidden) {
                // Alone, above and below other properties, inside another one, and in a comment.
                expect(shown(entry, [line]), line).toBe(below)
                expect(shown(entry, [line, ...open]), line).toBe(note(open))
                expect(shown(entry, [...open, line]), line).toBe(note(open))
                const inside = `inside:\n  ${line.replaceAll('\n', '\n  ')}\n  more: 1`
                const written = shown(entry, [...open, inside])
                expect(written, line).not.toContain('Ada')
                expect(readProperties(written), line).toEqual({ ...values, inside: { more: 1 } })
                expect(written.endsWith(`---\n${below}`), line).toBe(true)
            }
            for (const line of hidden.filter((one) => !/[?\\]/u.test(one))) {
                const comment = shown(entry, [`x: 1 # ${line}`, ...open])
                expect(readProperties(comment), line).toEqual({ x: 1, ...values })
                expect(comment, line).not.toContain('Ada')
            }
        })
    }

    // A public value that names a property of the list is no reason to write the note again.
    for (const name of ['sale price', "price's", 'price/unit']) {
        test(`leave a note with no private property as it is, also with a name such as "${name}" on the list`, () => {
            const open = note(['title: The price of tea # c', 'rating: 4.50', "x: 'it''s'"])
            expect(publicTextOf(open, [name, 'price'])).toBe(open)
        })
    }

    const kept: readonly [title: string, list: string[], lines: string[], values: unknown][] = [
        [
            'with a no-break space that YAML writes as an escape',
            ['a\u00a0b'],
            ['"a\\_b": Ada', 'z: 1'],
            { z: 1 }
        ],
        [
            'that is a number which the note writes in another form',
            ['2031'],
            ['2031.0: Ada', 'z: 2031'],
            { z: 2031 }
        ],
        [
            'in a comment, when a public value names it with an escape',
            ['lent_to'],
            ['z: "\\x6cent_to"', 'y: 1 # lent_to: Ada'],
            { z: 'lent_to', y: 1 }
        ],
        [
            'in a comment, when a name of the list is a quote',
            ['lent_to', '"'],
            ['a: \u2605 # lent_to: Ada'],
            { a: '\u2605' }
        ]
    ]
    for (const [title, list, lines, values] of kept) {
        test(`hide a property ${title}`, () => {
            const open = publicTextOf(note(lines), list)
            expect(open).not.toContain('Ada')
            expect(readProperties(open)).toEqual(values as Record<string, unknown>)
        })
    }

    test('hide each property of a long list, and no other one', () => {
        const names = Array.from('abcdefghijklmnopqrst', (letter) => `private_${letter}`)
        const lines = names.flatMap((name) => [`${name}: Ada`, `${name}s: 1`, `x_${name}: 2`])
        const open = lines.filter((line) => !line.endsWith('Ada'))
        expect(publicTextOf(note(lines), names)).toBe(note(open))
        expect(publicTextOf(note(open), names)).toBe(note(open))
    })
})

describe('the attachments of a note with a private property', () => {
    const published = {
        vaultPath: 'Games/Beehive.md',
        attachments: ['both.png', 'hidden.png', 'Media/written.png'].map((link) => ({
            link,
            url: `/-/attachments/${link}`
        }))
    }

    test('are the ones that its public text still links to', () => {
        const text = publicText(
            note(
                ['lent_to: ["[[hidden.png]]", "[[both.png]]"]', 'cover: "[[both.png]]"'],
                ['![A photo](Media/written.png)']
            )
        )
        const shown = withLinkedAttachments(published, new Set(linkPathsOf(text)))
        expect(shown.vaultPath).toBe(published.vaultPath)
        expect(shown.attachments.map((file) => file.link)).toEqual([
            'both.png',
            'Media/written.png'
        ])
    })

    test('are the ones of the manifest for a note that had no private property', () => {
        expect(withLinkedAttachments(published, undefined)).toBe(published)
    })
})
