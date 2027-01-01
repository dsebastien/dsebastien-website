import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { headingFor, headingIds } from '../src/rendering/anchors.ts'
import { Runner } from './batch.ts'
import { TranslationStore } from './cache.ts'
import { checkTranslation, isRefused } from './check.ts'
import { instructionsFor } from './instructions.ts'
import { marked, unmarked } from './marks.ts'
import { cutNote } from './parts.ts'
import { networkService, readKey } from './service.ts'
import { readSource, type SourceNote } from './source.ts'
import { frenchSigns } from './typography.ts'

const cache = resolve(import.meta.dir, '../../../.cache')
let folder = ''

beforeAll(() => {
    mkdirSync(cache, { recursive: true })
    folder = mkdtempSync(join(cache, 'translation-'))
})
afterAll(() => {
    rmSync(folder, { recursive: true, force: true })
})

// An invented note with everything that must stay on this machine. Each secret
// word stands one time, so a word in the request names the piece that leaked.
const NOTE = `---
lent_to: "[[Secretone Person]]"
title: "The lamp of the night train"
description: "How a small lamp saves a long night."
notes: "secrettwo"
cover: https://example.com/secretthree.png
aliases:
  - secretfour
tags:
  - train
---

# The lamp of the night train

The lamp is small, and it is enough for a long night. %% secretfive %%

<!-- secretseven -->

%%
secreteight
%%

Read [the guide of the lamps](https://example.com/secretnine?key=secretten) and [[Secreteleven/Night trains|the page of the trains]] before you go. <span class="secrettwelve">It helps</span>.

![[secretthirteen.png|A lamp on a table|300]]

\`\`\`dataview
LIST FROM "secretfourteen"
\`\`\`

The button \`BUTTON[secretfifteen]\` and the value \`= this.secretsixteen\` are not for the reader.

\`\`\`ts
const password = 'secretseventeen'
\`\`\`

See https://example.com/secreteighteen for more, or write to secretnineteen@example.com.

## What to take

- A lamp with two batteries
- A book ^secrettwenty
`

const words = [{ en: 'lamp', fr: 'lampe' }]
const recipe = {
    model: 'claude-sonnet-5-6',
    effort: 'low' as const,
    instructions: { en: instructionsFor('en', words), fr: instructionsFor('fr', words) }
}

describe('what leaves the machine', () => {
    test('no private property, comment, hidden part, code, address or target is in the body of a request', async () => {
        const store = process.env['CONTENT_STORE']
        const bodies: { path: string; body: string }[] = []
        // The real service, but for its address: the body is the one of the real one.
        const server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            fetch: async (request) => {
                const path = new URL(request.url).pathname
                bodies.push({ path, body: await request.text() })
                return path.endsWith('/count_tokens')
                    ? Response.json({ input_tokens: 1000 })
                    : Response.json({
                          id: 'batch-1',
                          type: 'message_batch',
                          created_at: '2031-03-14T07:30:00Z',
                          processing_status: 'in_progress',
                          request_counts: {
                              processing: 1,
                              succeeded: 0,
                              errored: 0,
                              canceled: 0,
                              expired: 0
                          }
                      })
            }
        })
        try {
            process.env['CONTENT_STORE'] = folder
            mkdirSync(join(folder, 'notes', 'Secretfolder'), { recursive: true })
            writeFileSync(join(folder, 'notes', 'Secretfolder', 'Lamp.md'), NOTE)
            const note = await readSource(
                { id: 'note-1', path: 'Secretfolder/Lamp.md', kind: 'note' },
                ['lent_to', 'notes']
            )
            const runner = new Runner({
                store: new TranslationStore(join(folder, 'privacy')),
                recipe,
                monthlyLimit: 10,
                service: networkService('a key of a test', server.url.href),
                now: () => new Date('2031-03-14T07:30:00Z'),
                makeId: () => 'run1'
            })
            await runner.send(runner.plan([note]))
        } finally {
            if (store === undefined) delete process.env['CONTENT_STORE']
            else process.env['CONTENT_STORE'] = store
            await server.stop(true)
        }
        expect(bodies.map(({ path }) => path)).toEqual([
            '/v1/messages/count_tokens',
            '/v1/messages/batches'
        ])
        for (const { body } of bodies) {
            expect(body.toLowerCase()).not.toContain('secret')
            expect(body).not.toContain('lent_to')
            expect(body).not.toContain('example.com')
            // What a reader sees is there.
            for (const text of [
                'The lamp of the night train',
                'How a small lamp saves a long night.',
                'the guide of the lamps',
                'the page of the trains',
                'A lamp on a table',
                'A lamp with two batteries'
            ]) {
                expect(body).toContain(text)
            }
        }
    })

    test('only the variable of the key is read, and no error holds a line of its file', () => {
        const file = join(folder, 'keys')
        const value = ['invented', 'value'].join('-')
        writeFileSync(file, `OTHER=${value}-of-another\nNOTES_TRANSLATION_API_KEY="${value}"\n`)
        expect(readKey(file)).toBe(value)
        writeFileSync(file, `OTHER=${value}\n`)
        expect(() => readKey(file)).toThrow(/^NOTES_TRANSLATION_API_KEY is not set$/u)
    })
})

describe('the marks', () => {
    const TEXT =
        'See [the **guide**](https://example.com/a), [[Night trains]], `npm run build` and #train/night: it is <b>free</b>.[^1]'

    test('a text goes through its marks and comes back', () => {
        const text = marked(TEXT)
        expect(text.text).toBe(
            'See <a1>the **guide**</a1>, <a2>Night trains</a2>, <k3>npm run build</k3> and <k4>#train/night</k4>: it is <x5/>free<x6/>.<x7/>'
        )
        expect(unmarked(text.text, text)).toBe(TEXT)
    })

    test('what is in a mark comes from the source, whatever the model writes in it', () => {
        const text = marked(TEXT)
        const answer =
            'Avec <k3>npm lance build</k3>, regarde <a2>les trains de nuit</a2>, <a1>le **guide**</a1> et <k4>#nuit</k4> : <x5/>gratuit<x6/>.<x7/>'
        expect(unmarked(answer, text)).toBe(
            'Avec `npm run build`, regarde [[Night trains|les trains de nuit]], [le **guide**](https://example.com/a) et #train/night : <b>gratuit</b>.[^1]'
        )
    })

    test.each([
        ['an entity', 'The lamp&nbsp;is on', '&nbsp;'],
        ['a name with an underscore', 'Set LAMP_MODE to on', 'LAMP_MODE'],
        ['a path', 'Open C:\\Lamps\\Night Trains now', 'C:\\Lamps\\Night Trains'],
        ['a placeholder', 'The name is {{title}} here', '{{title}}'],
        ['a run of signs of code', 'The `!`lamp`` and `on` here', '`on`'],
        ['a tag in bold', 'The tag **#lamp** here', '#lamp']
    ])('%s is a mark', (_, text, kept) => {
        const { marks } = marked(text)
        expect(marks.map((mark) => ('source' in mark ? mark.source : ''))).toContain(kept)
        expect(unmarked(marked(text).text, marked(text))).toBe(text)
    })

    test('a name with a hash in quotation marks does not become a tag in French', () => {
        const text = marked('Many tags ("#night_train")')
        const answer = frenchSigns(text.text.replace('Many', 'Beaucoup de'), text.text)
        expect(unmarked(answer, text)).toBe('Beaucoup de tags («\u00A0\\#night_train\u00A0»)')
    })

    test.each([
        [
            'See the lamp 4.1.3: <x1/>',
            'Voir the lamp 4.1.3: <x1/>',
            'Voir the lamp 4.1.3\u00A0: <x1/>'
        ],
        [
            'Click "Set status: Done"',
            'Clique sur « Set status: Done »',
            'Clique sur «\u00A0Set status: Done\u00A0»'
        ],
        ['Read Show Your Work!', 'Lis Show Your Work!', 'Lis Show Your Work!']
    ])('the signs of "%s"', (source, answer, wanted) => {
        expect(frenchSigns(answer, source)).toBe(wanted)
    })

    test.each([
        ['a mark is missing', (text: string) => text.replace('<x7/>', '')],
        ['a mark is there two times', (text: string) => `${text}<x7/>`],
        ['a mark is invented', (text: string) => `${text}<x8/>`],
        ['a mark has another letter', (text: string) => text.replace('<x7/>', '<k7/>')],
        ['a mark is not closed', (text: string) => text.replace('</a1>', '')],
        ['a link has no text', (text: string) => text.replace('Night trains', '')],
        ['the text of a link closes it', (text: string) => text.replace('Night trains', 'a]] b')]
    ])('refused: %s', (_, broken) => {
        const text = marked(TEXT)
        expect(() => unmarked(broken(text.text), text)).toThrow()
    })
})

/** A note of the test, and its translation from a table of the texts. */
function translated(text: string, table: Readonly<Record<string, string>>, noteType?: string) {
    const note: SourceNote = {
        id: 'note-1',
        path: 'Night trains.md',
        kind: 'note',
        from: 'en',
        to: 'fr',
        text,
        ...(noteType === undefined ? {} : { noteType })
    }
    const cut = cutNote(note)
    const result = cut.restore(
        new Map(cut.parts.map((part) => [part.index, table[part.text] ?? part.text]))
    )
    return { note, result, parts: cut.parts.map((part) => part.text) }
}

describe('the cut', () => {
    test('a quote keeps its text and gets its translation under it', () => {
        const { result } = translated(
            '# The quote\n\n> The night is long, and the train is slow.\n> -- An invented driver\n',
            {
                'The quote': 'La citation',
                'The night is long, and the train is slow.':
                    'La nuit est longue, et le train est lent.'
            },
            'quotes'
        )
        expect(result).toContain(
            '> The night is long, and the train is slow.\n> -- An invented driver\n\n> [!translation] Traduction\n> La nuit est longue, et le train est lent.\n'
        )
    })

    test.each([
        ['a quote that is only a link', '> [[The night is long, and the train is slow]]\n'],
        [
            'a line in the middle of a callout',
            '> [!info] About the lamp\n> - "The lamp is old." — An invented driver\n'
        ]
    ])('no translation goes under %s', (_, text) => {
        expect(translated(`# The quote\n\n${text}`, {}).result).not.toContain('[!translation]')
    })

    test('a quote whose lines have no sign is one quote, and its HTML stays text', () => {
        const { note, result } = translated(
            '# The quote\n\n > Why does the `<lamp>` of the train\n shine in the night?\n\nThe end of the line.\n',
            {
                'Why does the <lamp> of the train': 'Pourquoi la <lamp> du train',
                'shine in the night?': 'brille-t-elle dans la nuit ?',
                'The end of the line.': 'Le bout de la ligne.',
                'The quote': 'La citation'
            },
            'quotes'
        )
        expect(result).toContain(
            '\n\n> [!translation] Traduction\n> Pourquoi la \\<lamp> du train\n> brille-t-elle dans la nuit\u00A0?\n\n'
        )
        expect(
            checkTranslation({
                source: note.text,
                result,
                from: 'en',
                to: 'fr',
                kind: 'note',
                noteType: 'quotes'
            }).filter(({ level }) => level === 'refuse')
        ).toEqual([])
    })

    test('the suffix of a note type is there one time, also when the model writes it', () => {
        const note: SourceNote = {
            id: 'note-1',
            path: 'Night trains (MoC).md',
            kind: 'note',
            from: 'en',
            to: 'fr',
            suffix: ' (MoC)',
            text: '# Night trains (MoC)\n'
        }
        const cut = cutNote(note)
        expect(cut.parts.map(({ text }) => text)).toEqual(['Night trains'])
        expect(cut.restore(new Map([[0, 'Trains de nuit (MoC)']]))).toContain(
            '# Trains de nuit (MoC)\n'
        )
    })

    test('the title of a movie stays', () => {
        const { result, parts } = translated(
            '# The Night Train (Movie)\n\n## Description\n\nA train that never stops.\n',
            {},
            'movies'
        )
        expect(parts).toEqual(['Description', 'A train that never stops.'])
        expect(result).toContain('# The Night Train (Movie)')
    })

    test('the keyword of a link card, a live query and a block id are never a text to translate', () => {
        const { parts } = translated(
            '# Trains\n\nLINK: [[Night trains]]\n\nLINK: [The lamp shop](https://example.com)\n\nGIST: https://example.com/a\n\nTake a lamp with you. ^lamp\n',
            {}
        )
        expect(parts).toEqual(['Trains', 'Take a lamp with you.'])
    })
})

describe('the anchors', () => {
    const SOURCE =
        '# Night trains\n\nSee [[#What to take]].\n\n## What to take\n\nThe lamp is for the night.\n\n## Open questions\n\nWhere is the end of the line?\n'
    const TABLE = {
        'Night trains': 'Trains de nuit',
        'See <a1>What to take</a1>.': 'Voir <a1>Quoi emporter</a1>.',
        'What to take': 'Quoi emporter',
        'The lamp is for the night.': 'La lampe est pour la nuit.',
        'Open questions': 'Questions ouvertes',
        'Where is the end of the line?': 'Où est le bout de la ligne ?'
    }
    const headingsOf = (text: string) =>
        [...text.matchAll(/^(#+) (.*)$/gmu)].map(([, signs = '', title = '']) => ({
            depth: signs.length,
            text: title
        }))

    test('a link to a heading leads to the same place in both languages', () => {
        const { note, result } = translated(SOURCE, TABLE)
        expect(
            isRefused(
                checkTranslation({ source: SOURCE, result, from: 'en', to: 'fr', kind: note.kind })
            )
        ).toBe(false)
        // The link keeps the heading of the source, and shows the translated one.
        expect(result).toContain('[[#What to take|Quoi emporter]]')
        expect(result).toContain('## Quoi emporter')
        // The translated page takes the ids of the source page, by the order of
        // the headings: the check refuses another number or level of headings.
        const source = headingsOf(SOURCE)
        const shown = headingsOf(result)
        const ids = headingIds(source)
        expect(shown.map(({ depth }) => depth)).toEqual(source.map(({ depth }) => depth))
        const page = shown.map((heading, at) => ({ ...heading, id: ids[at] ?? '' }))
        const target = headingFor(
            source.map((heading, at) => ({ ...heading, id: ids[at] ?? '' })),
            'What to take'
        )
        expect(page.find(({ id }) => id === target)?.text).toBe('Quoi emporter')
    })

    test('without the ids of the source the same link leads nowhere', () => {
        const { result } = translated(SOURCE, TABLE)
        const shown = headingsOf(result)
        const own = headingIds(shown)
        const page = shown.map((heading, at) => ({ ...heading, id: own[at] ?? '' }))
        expect(headingFor(page, 'What to take')).toBeUndefined()
    })
})
