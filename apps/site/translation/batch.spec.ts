import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MOST_ATTEMPTS, Runner, type Finished } from './batch.ts'
import { TranslationStore, type Recipe } from './cache.ts'
import { FakeService } from './fake-service.ts'
import { instructionsFor } from './instructions.ts'
import type { SourceNote } from './source.ts'

const WORDS = {
    'The bell of the harbor': 'La cloche du port',
    'The old bell rings when the fog comes in from the sea.':
        'La vieille cloche sonne quand le brouillard arrive de la mer.',
    'The boats wait for it, and they come back one by one.':
        "Les bateaux l'attendent, et ils reviennent un par un.",
    'Nobody knows who made the bell, but it is the heart of the town.':
        'Personne ne sait qui a fait la cloche, mais elle est le cœur de la ville.',
    'Nobody knows who made the bell, and it is the pride of the town.':
        'Personne ne sait qui a fait la cloche, et elle est la fierté de la ville.'
}
const [title = '', first = '', second = '', third = '', changed = ''] = Object.keys(WORDS)

function noteOf(paragraphs: readonly string[], id = 'note-1'): SourceNote {
    return {
        id,
        path: `Harbor/${id}.md`,
        kind: 'note',
        from: 'en',
        to: 'fr',
        text: `---\ntags:\n  - harbor\n---\n\n# ${title}\n\n${paragraphs.join('\n\n')}\n`
    }
}

const NOTE = noteOf([first, second, third])
const words = [{ en: 'harbor', fr: 'port' }]
const recipe: Recipe = {
    model: 'claude-sonnet-5-6',
    effort: 'low',
    instructions: { en: instructionsFor('en', words), fr: instructionsFor('fr', words) }
}

const cache = resolve(import.meta.dir, '../../../.cache')
let folder = ''
let service = new FakeService(WORDS)
let ids = 0

beforeEach(() => {
    mkdirSync(cache, { recursive: true })
    folder = mkdtempSync(join(cache, 'translation-'))
    service = new FakeService(WORDS)
    ids = 0
})
afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
})

/** A runner as a program that just started: it knows only what is on the disk. */
function start(options: { monthlyLimit?: number; recipe?: Recipe } = {}): Runner {
    return new Runner({
        store: new TranslationStore(folder),
        recipe: options.recipe ?? recipe,
        monthlyLimit: options.monthlyLimit ?? 10,
        service,
        now: () => service.now,
        makeId: () => `run${String((ids += 1))}`
    })
}

/** One pass: send what is missing, wait, collect, make the texts. */
async function pass(notes: readonly SourceNote[], runner = start()): Promise<Finished[]> {
    service.isOpen = true
    await runner.send(runner.plan(notes))
    service.isOpen = false
    await start().collect()
    return start().finish(notes)
}

const partsOf = (message: string | undefined): string[] =>
    [...(message ?? '').matchAll(/^\[\d+ \w+\] (.*)$/gmu)].map(([, text = '']) => text)

describe('the cache', () => {
    test('a second run asks nothing', async () => {
        const [done] = await pass([NOTE])
        expect(done?.record.findings).toEqual([])
        expect(done?.record.state).toBe('shown')
        expect(done?.text).toContain('# La cloche du port')
        expect(service.requests).toHaveLength(1)

        const runner = start()
        const plan = runner.plan([NOTE])
        expect(plan.requests).toHaveLength(0)
        expect(plan.notes.fresh).toBe(1)
        expect((await runner.send(plan)).runs).toHaveLength(0)
        expect(service.requests).toHaveLength(1)
    })

    test('after a change of one paragraph only this paragraph goes, with the present text as example', async () => {
        await pass([NOTE])
        const [done] = await pass([noteOf([first, second, changed])])
        expect(service.requests).toHaveLength(2)
        const message = service.requests[1]?.message
        expect(partsOf(message)).toEqual([changed])
        // The old text of this place and the part before it, with their translations.
        expect(message).toContain(`${third} => ${WORDS[third as keyof typeof WORDS]}`)
        expect(message).toContain(`${second} => ${WORDS[second as keyof typeof WORDS]}`)
        expect(done?.record.state).toBe('shown')
        expect(done?.text).toContain('la fierté de la ville')
        expect(done?.text).toContain('Les bateaux')
    })

    test('a paragraph that moves asks nothing', async () => {
        await pass([NOTE])
        const [done] = await pass([noteOf([third, first, second])])
        expect(service.requests).toHaveLength(1)
        expect(done?.record.state).toBe('shown')
    })

    test('another model, instruction or word keeps the old text until everything is asked again', async () => {
        await pass([NOTE])
        const others: Recipe[] = [
            { ...recipe, model: 'claude-opus-5-6' },
            {
                ...recipe,
                instructions: {
                    ...recipe.instructions,
                    en: instructionsFor('en', [{ en: 'harbor', fr: 'havre' }])
                }
            }
        ]
        for (const other of others) {
            const runner = start({ recipe: other })
            const plan = runner.plan([NOTE])
            expect(plan.notes.older).toBe(1)
            expect(plan.requests).toHaveLength(0)
            expect(runner.plan([NOTE], true).parts).toBe(4)
        }
    })

    test('a correction by hand stays, also when everything is asked again', async () => {
        await pass([NOTE])
        const store = new TranslationStore(folder)
        const record = store.record(NOTE.id, 'en', 'fr')
        const byHand = 'Cette vieille cloche sonne dès que le brouillard vient de la mer.'
        store.write({
            ...record,
            parts: record.parts.map((part) =>
                part.source === first ? { ...part, text: byHand, by: 'hand' } : part
            )
        })
        const plan = start({ recipe: { ...recipe, effort: 'high' } }).plan([NOTE], true)
        expect(partsOf(plan.requests[0]?.request.message)).not.toContain(first)
        await pass([NOTE], start({ recipe: { ...recipe, effort: 'high' } }))
        const [done] = await pass([noteOf([first, second, changed])])
        expect(done?.text).toContain(byHand)
    })

    test('a heading of 20 notes goes one time', () => {
        const notes = Array.from({ length: 20 }, (_, at) =>
            noteOf([`Text number ${String(at)} of the harbor.`], `note-${String(at)}`)
        )
        const all = start()
            .plan(notes)
            .requests.flatMap(({ request }) => partsOf(request.message))
        expect(all.filter((text) => text === title)).toHaveLength(1)
        expect(all).toHaveLength(21)
    })
})

describe('the batch', () => {
    test('a batch is collected after a restart', async () => {
        const runner = start()
        await runner.send(runner.plan([NOTE]))
        // The batch is open: nothing to collect, and the note is not sent again.
        expect((await start().collect()).open).toBe(1)
        expect(start().plan([NOTE]).requests).toHaveLength(0)
        expect(start().plan([NOTE]).notes.waiting).toBe(1)

        service.isOpen = false
        const report = await start().collect()
        expect(report.runs).toBe(1)
        // 1,000 input, 2,000 read from the cache and 500 output tokens.
        expect(report.price).toBeCloseTo((1000 * 1 + 2000 * 0.05 + 500 * 5) / 1_000_000, 10)
        expect(start().finish([NOTE])[0]?.record.state).toBe('shown')
        // A second collection changes nothing.
        expect((await start().collect()).runs).toBe(0)
    })

    test('a stop between the sending and its answer: the batch is found again and never paid twice', async () => {
        service.losesAnswer = true
        const runner = start()
        const failure = await runner.send(runner.plan([NOTE])).catch(String)
        expect(failure).toBe('Error: the connection closed')
        service.losesAnswer = false
        service.isOpen = false
        expect(start().plan([NOTE]).requests).toHaveLength(0)
        expect((await start().collect()).runs).toBe(1)
        expect(start().finish([NOTE])[0]?.record.state).toBe('shown')
        expect(service.requests).toHaveLength(1)
    })

    test('a sending that never reached the service goes again', async () => {
        const offline = new FakeService(WORDS)
        offline.create = () => Promise.reject(new Error('no network'))
        const runner = new Runner({
            store: new TranslationStore(folder),
            recipe,
            monthlyLimit: 10,
            service: offline,
            now: () => service.now,
            makeId: () => 'lost1'
        })
        const failure = await runner.send(runner.plan([NOTE])).catch(String)
        expect(failure).toBe('Error: no network')
        await start().collect()
        expect(start().used()).toBe(0)
        expect(start().plan([NOTE]).requests).toHaveLength(1)
    })

    test.each(['expired', 'overloaded'] as const)(
        'a request that is %s goes again and is no attempt',
        async (trouble) => {
            for (let time = 0; time <= MOST_ATTEMPTS; time += 1) {
                service.troubles = [trouble]
                const [done] = await pass([NOTE])
                expect(done?.record.state).toBe('open')
                expect(done?.text).toBeUndefined()
            }
            const [done] = await pass([NOTE])
            expect(done?.record.state).toBe('shown')
        }
    )

    test.each(['errored', 'refusal', 'max_tokens', 'schema_enforcement_failed', 'broken'] as const)(
        'a request with the end "%s" goes again, and stops after some attempts',
        async (trouble) => {
            for (let time = 0; time < MOST_ATTEMPTS; time += 1) {
                service.troubles = [trouble]
                const [done] = await pass([NOTE])
                expect(done?.text).toBeUndefined()
            }
            expect(service.requests).toHaveLength(MOST_ATTEMPTS)
            expect(start().plan([NOTE]).requests).toHaveLength(0)
            expect(start().plan([NOTE]).notes.stuck).toBe(1)
        }
    )

    test('one broken request of two stops nothing of the other', async () => {
        const long = Array.from(
            { length: 80 },
            (_, at) => `${first} ${second} The number of this night is ${String(at + 100)}.`
        )
        // The results come in the reverse order: the last request is the one of the long note.
        service.troubles = ['broken']
        const notes = [NOTE, noteOf(long, 'note-2')]
        const [done, broken] = await pass(notes)
        expect(service.requests).toHaveLength(2)
        expect(done?.record.state).toBe('shown')
        expect(broken?.record.state).toBe('open')
    })

    test('the first piece of a very long note goes alone, and the others follow with its terms', async () => {
        const nights = Array.from(
            { length: 400 },
            (_, at) => `${first} ${second} The number of this night is ${String(at + 100)}.`
        )
        const notes = [noteOf([third, ...nights], 'note-2')]
        const french = nights.map((_, at): [string, string] => [
            nights[at] ?? '',
            `La vieille cloche sonne quand le brouillard arrive de la mer. Les bateaux l'attendent, et ils reviennent un par un. Le numéro de cette nuit est ${String(at + 100)}.`
        ])
        service = new FakeService({ ...WORDS, ...Object.fromEntries(french) })
        const whole = start().plan(notes)
        const later = whole.requests.filter(({ isLater }) => isLater).length
        expect(later).toBeGreaterThan(1)
        // The price is the one of the whole note, and the first batch has one piece only.
        expect(whole.parts).toBe(nights.length + 2)
        await pass(notes)
        expect(service.requests).toHaveLength(1)
        expect(service.requests[0]?.message).not.toContain('Already translated')

        await pass(notes)
        expect(service.requests).toHaveLength(whole.requests.length)
        for (const { message } of service.requests.slice(1)) {
            expect(message.includes('# Already translated: ')).toBe(true)
        }
        expect(start().plan(notes).requests).toHaveLength(0)
    })

    test('a note that fits in one request is not cut', () => {
        const nights = Array.from(
            { length: 150 },
            (_, at) => `${first} The number of this night is ${String(at + 100)}.`
        )
        const notes = [noteOf([...nights, '## The second half', ...nights.slice(0, 80)], 'note-2')]
        expect(start().plan(notes).requests).toHaveLength(1)
    })

    test('a line that stands again under another heading has its own translation', async () => {
        const drawn = noteOf([`## Comics\n\n- ${first}\n\n## Albums\n\n- ${first}\n- ${first}`])
        await pass([drawn])
        expect(partsOf(service.requests[0]?.message)).toEqual([
            title,
            'Comics',
            first,
            'Albums',
            first
        ])
        const store = new TranslationStore(folder)
        const record = store.record(drawn.id, 'en', 'fr')
        const [one, two] = record.parts.filter(({ source }) => source.startsWith(first))
        store.write({
            ...record,
            key: '',
            parts: record.parts.map((part) =>
                part.source === two?.source ? { ...part, text: 'La cloche des albums.' } : part
            )
        })
        expect(one?.source).toBe(first)
        const [done] = start().finish([drawn])
        expect(done?.text).toContain(
            `## Comics\n\n- ${WORDS[first as keyof typeof WORDS]}\n\n## Albums\n\n- La cloche des albums.\n- La cloche des albums.`
        )
        expect(start().plan([drawn]).requests).toHaveLength(0)
    })

    test('a translation that the check refuses is not shown, and only its parts go again', async () => {
        const wrong = new FakeService({ ...WORDS, [second]: second })
        const right = service
        service = wrong
        const [refused] = await pass([NOTE])
        expect(refused?.record.state).toBe('refused')
        expect(refused?.record.findings.join()).toContain('language')
        service = right
        const [done] = await pass([NOTE])
        expect(partsOf(service.requests[0]?.message)).toEqual([second])
        expect(done?.record.state).toBe('shown')
    })

    test('the price is known before the start, from a count of the tokens', async () => {
        const runner = start()
        const { requests } = runner.plan([NOTE])
        const price = await runner.price(requests)
        expect(price.isCounted).toBe(true)
        const [request] = requests
        const characters =
            (request?.request.system.length ?? 0) + (request?.request.message.length ?? 0)
        expect(price.inputTokens).toBeCloseTo(characters / 3, -1)
        expect(price.expected).toBeGreaterThan(0)
        expect(price.most).toBeGreaterThan(price.expected)
        expect(service.requests).toHaveLength(0)
    })

    test('at the limit of the month it stops, and goes on in the next month', async () => {
        const notes = Array.from({ length: 30 }, (_, at) =>
            noteOf(
                Array.from(
                    { length: 20 },
                    (_, line) =>
                        `${first} This is the night ${String(at * 100 + line)} of the long winter.`
                ),
                `note-${String(at)}`
            )
        )
        const plan = start().plan(notes)
        const { expected } = await start().price(plan.requests)
        const runner = start({ monthlyLimit: expected / 2 })
        const sent = await runner.send(plan)
        expect(sent.waiting).toBeGreaterThan(0)
        expect(service.requests.length).toBeGreaterThan(0)
        expect(runner.used()).toBeLessThanOrEqual(expected / 2)
        // The same month: no room for more than what is left.
        const before = service.requests.length
        await runner.send(runner.plan(notes))
        expect(runner.used()).toBeLessThanOrEqual(expected / 2)
        service.now = new Date('2031-04-01T00:00:00Z')
        const next = await runner.send(runner.plan(notes))
        expect(next.runs.length).toBeGreaterThan(0)
        expect(service.requests.length).toBeGreaterThan(before)
    })
})
