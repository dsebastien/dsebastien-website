import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
    examplesFor,
    hashOf,
    readJson,
    recipeKey,
    SHARED_ID,
    termsFor,
    translationKey,
    withTexts,
    workFor,
    writeWhole,
    type PartTranslation,
    type Recipe,
    type TranslationRecord,
    type TranslationStore
} from './cache.ts'
import { checkTranslation, isRefused } from './check.ts'
import { cutNote, PartError, textOfKey, type CutNote, type Part } from './parts.ts'
import {
    AnswerError,
    messageOf,
    LARGEST_NOTE,
    packed,
    piecesOf,
    readAnswer,
    sizeOf,
    type RequestPlan,
    type Segment
} from './request.ts'
import type { ServiceRequest, TranslationService, Usage } from './service.ts'
import type { Language, SourceNote } from './source.ts'

// The batches: what to send, its price before the start, the sending, and the
// collection, also after a stop at any point. Everything that a run needs is
// in one file per run, which is written before the service is asked: a run
// that stopped between the two is found again in the list of the service.

/** The prices of a model in a batch, in dollars per million tokens. */
interface Prices {
    readonly input: number
    readonly output: number
    readonly cacheWrite: number
    readonly cacheRead: number
}

/** The prices of 2027-01-01, half of the prices of a direct request. */
const PRICES: Readonly<Record<string, Prices>> = {
    'claude-sonnet-5-6': { input: 1, output: 5, cacheWrite: 2, cacheRead: 0.05 },
    'claude-opus-5-6': { input: 2, output: 10, cacheWrite: 4, cacheRead: 0.1 }
}

/** What the trial measured: the tokens of the text and of the answer per character of the source. */
export interface Ratios {
    readonly input: number
    readonly output: number
}
export const MEASURED: Ratios = { input: 0.4, output: 0.73 }

/** The part of the expected price that a run reserves above it, so that a limit holds. */
const MARGIN = 1.3
/** The most requests of one batch. The service takes 100,000 or 256 MB; the instructions are in each request. */
const MOST_REQUESTS = 5000
/** How often a part goes before a person must look. */
export const MOST_ATTEMPTS = 3
/** A text that stands in so many notes is translated one time for all of them. */
const SHARED_FROM = 20
/** The requests that the service counts for the price: the others follow by their characters. */
const MOST_COUNTED = 60

interface StoredSegment {
    readonly noteId: string
    /** The keys of the parts: the answer is stored by them. */
    readonly parts: readonly string[]
}

interface StoredRequest {
    readonly customId: string
    readonly segments: readonly StoredSegment[]
}

export interface Run {
    readonly id: string
    readonly createdAt: string
    readonly from: Language
    readonly to: Language
    readonly model: string
    readonly recipe: string
    readonly requests: readonly StoredRequest[]
    /** What the run takes from the limit of its month until its real price is known. */
    readonly reserved: number
    /**
     * `asked`: written before the service was asked. `sent`: the service has
     * it. `collected`: its results are stored. `lost`: the service never got it.
     */
    readonly state: 'asked' | 'sent' | 'collected' | 'lost'
    readonly batchId?: string
    readonly price?: number
    readonly usage?: Usage
    readonly results?: Readonly<Record<string, number>>
}

export interface PlannedRequest {
    readonly plan: RequestPlan
    readonly request: ServiceRequest
    /** The characters of the source texts. */
    readonly size: number
    /** True for a piece of a long note that waits for the terms of the first piece: it goes in the next pass. */
    readonly isLater: boolean
}

export interface BatchPlan {
    readonly requests: readonly PlannedRequest[]
    readonly notes: { fresh: number; older: number; send: number; waiting: number; stuck: number }
    /** The characters to send, and how many parts they are. */
    readonly characters: number
    readonly parts: number
}

export interface Price {
    readonly inputTokens: number
    readonly outputTokens: number
    /** The expected price in dollars. */
    readonly expected: number
    /** When every answer takes all the tokens that it may take. */
    readonly most: number
    /** True when the service counted the tokens of the texts, false when they follow from the characters. */
    readonly isCounted: boolean
}

export interface RunnerOptions {
    readonly store: TranslationStore
    readonly recipe: Recipe
    /** The most dollars of one month. */
    readonly monthlyLimit: number
    readonly service?: TranslationService
    readonly now: () => Date
    /** A new short id of letters and digits for a run. */
    readonly makeId: () => string
    readonly ratios?: Ratios
}

export interface CollectReport {
    readonly runs: number
    readonly open: number
    readonly price: number
    readonly usage: Usage
    /** Each reason why a request or a part goes again, with its number. */
    readonly again: ReadonlyMap<string, number>
}

const NO_USAGE: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, thinking: 0 }

function added(left: Usage, right: Usage): Usage {
    return {
        input: left.input + right.input,
        cacheWrite: left.cacheWrite + right.cacheWrite,
        cacheRead: left.cacheRead + right.cacheRead,
        output: left.output + right.output,
        thinking: left.thinking + right.thinking
    }
}

function pricesOf(model: string): Prices {
    const prices = PRICES[model]
    if (prices === undefined) throw new Error(`the price of the model ${model} is not known`)
    return prices
}

export function priceOf(model: string, usage: Usage): number {
    const { input, output, cacheWrite, cacheRead } = pricesOf(model)
    return (
        (usage.input * input +
            usage.cacheWrite * cacheWrite +
            usage.cacheRead * cacheRead +
            usage.output * output) /
        1_000_000
    )
}

/** The key of a part that failed: the note, the language and the text. */
function failureKey(noteId: string, to: Language, text: string): string {
    return hashOf(noteId, to, text).slice(0, 24)
}

function titleOf(note: SourceNote): string {
    return (note.path.split('/').at(-1) ?? '').replace(/\.(?:md|canvas)$/u, '')
}

/** A note after the collection. */
export interface Finished {
    readonly note: SourceNote
    readonly record: TranslationRecord
    readonly text?: string
}

export class Runner {
    readonly #options: RunnerOptions
    readonly #runs: string
    readonly #failuresFile: string

    constructor(options: RunnerOptions) {
        this.#options = options
        this.#runs = join(options.store.folder, 'runs')
        this.#failuresFile = join(options.store.folder, 'failures.json')
    }

    get #service(): TranslationService {
        const { service } = this.#options
        if (service === undefined) throw new Error('this step needs the service')
        return service
    }

    runs(): Run[] {
        if (!existsSync(this.#runs)) return []
        return readdirSync(this.#runs)
            .filter((file) => file.endsWith('.json'))
            .map((file) => readJson(join(this.#runs, file)) as Run)
            .sort((left, right) => (left.createdAt < right.createdAt ? -1 : 1))
    }

    #write(run: Run): void {
        writeWhole(join(this.#runs, `${run.id}.json`), `${JSON.stringify(run)}\n`)
    }

    #failures(): Record<string, { count: number; reason: string }> {
        return (readJson(this.#failuresFile) ?? {}) as Record<
            string,
            { count: number; reason: string }
        >
    }

    /** What is used of the limit of the present month: the real prices, and what the open runs reserve. */
    used(): number {
        const month = this.#options.now().toISOString().slice(0, 7)
        return this.runs()
            .filter((run) => run.createdAt.startsWith(month) && run.state !== 'lost')
            .reduce((sum, run) => sum + (run.price ?? run.reserved), 0)
    }

    /** What the notes need now, as requests. Nothing is sent and nothing is written. */
    plan(notes: readonly SourceNote[], all = false): BatchPlan {
        const { store, recipe } = this.#options
        const inFlight = new Set(
            this.runs()
                .filter((run) => run.state === 'asked' || run.state === 'sent')
                .flatMap((run) =>
                    run.requests.flatMap(({ segments }) =>
                        segments.flatMap(({ noteId, parts }) =>
                            parts.map((text) => failureKey(noteId, run.to, text))
                        )
                    )
                )
        )
        const failures = this.#failures()
        const counts = { fresh: 0, older: 0, send: 0, waiting: 0, stuck: 0 }
        const requests: PlannedRequest[] = []
        for (const from of ['en', 'fr'] as const) {
            const to: Language = from === 'en' ? 'fr' : 'en'
            const shared = store.record(SHARED_ID, from, to)
            const open: { segment: Segment; isLater: boolean }[] = []
            const uses = new Map<string, number>()
            for (const note of notes) {
                if (note.from !== from) continue
                const cut = cutNote(note)
                const record = store.record(note.id, from, to)
                const work = workFor(note, cut, record, shared, recipe, all)
                if (work.kind !== 'send') {
                    counts[work.kind] += 1
                    continue
                }
                const parts = work.missing.filter((part) => {
                    const key = failureKey(note.id, to, part.key)
                    return !inFlight.has(key) && (failures[key]?.count ?? 0) < MOST_ATTEMPTS
                })
                if (parts.length === 0) {
                    const isInFlight = work.missing.some((part) =>
                        inFlight.has(failureKey(note.id, to, part.key))
                    )
                    counts[isInFlight ? 'waiting' : 'stuck'] += 1
                    continue
                }
                counts.send += 1
                for (const part of parts) uses.set(part.key, (uses.get(part.key) ?? 0) + 1)
                const near = examplesFor(cut, record, work)
                const isLong = sizeOf(cut.parts) > LARGEST_NOTE
                let before: string[] = []
                for (const [index, piece] of piecesOf(parts).entries()) {
                    const terms = isLong ? termsFor(piece, record) : []
                    const examples = [...terms, ...(index === 0 ? near : [])]
                    open.push({
                        segment: {
                            noteId: note.id,
                            title: titleOf(note),
                            ...(note.noteType === undefined ? {} : { noteType: note.noteType }),
                            parts: piece,
                            ...(before.length > 0 ? { before } : {}),
                            ...(examples.length > 0 ? { examples } : {})
                        },
                        isLater: index > 0 && record.parts.length === 0
                    })
                    before = piece.slice(-2).map((part) => part.text)
                }
            }
            const common = new Set(
                [...uses].filter(([, count]) => count >= SHARED_FROM).map(([key]) => key)
            )
            const segments: Segment[] = []
            const later: Segment[] = []
            if (common.size > 0) {
                const parts = [...common].map((key, index): Part => ({
                    index,
                    kind: 'heading',
                    text: textOfKey(key),
                    key
                }))
                segments.push({
                    noteId: SHARED_ID,
                    title: 'Headings and labels that many notes share, each on its own',
                    parts: parts.filter(
                        ({ key }) =>
                            !inFlight.has(failureKey(SHARED_ID, to, key)) &&
                            (failures[failureKey(SHARED_ID, to, key)]?.count ?? 0) < MOST_ATTEMPTS
                    )
                })
            }
            for (const { segment, isLater } of open) {
                const parts = segment.parts.filter(({ key }) => !common.has(key))
                if (parts.length > 0) (isLater ? later : segments).push({ ...segment, parts })
            }
            for (const plan of packed(segments, from, to)) {
                requests.push(this.#requestOf(plan, false))
            }
            for (const plan of packed(later, from, to)) requests.push(this.#requestOf(plan, true))
        }
        return {
            requests,
            notes: counts,
            characters: requests.reduce((sum, { size }) => sum + size, 0),
            parts: requests.reduce(
                (sum, { plan }) =>
                    sum + plan.segments.reduce((count, { parts }) => count + parts.length, 0),
                0
            )
        }
    }

    #requestOf(plan: RequestPlan, isLater: boolean): PlannedRequest {
        const { recipe } = this.#options
        const message = messageOf(plan)
        const size = plan.segments.reduce(
            (sum, { parts }) => sum + parts.reduce((count, { text }) => count + text.length, 0),
            0
        )
        return {
            plan,
            size,
            isLater,
            request: {
                customId: '',
                model: recipe.model,
                effort: recipe.effort,
                system: recipe.instructions[plan.from],
                message,
                // Two times the expected answer, and room for the thinking of a short one.
                mostTokens: Math.ceil(size * this.#ratios.output * 2) + 2000
            }
        }
    }

    get #ratios(): Ratios {
        return this.#options.ratios ?? MEASURED
    }

    /** The price of requests before they go. With the service, it counts the tokens: that is free. */
    async price(requests: readonly PlannedRequest[]): Promise<Price> {
        const { service, recipe } = this.#options
        const prices = pricesOf(recipe.model)
        const size = requests.reduce((sum, request) => sum + request.size, 0)
        const message = requests.reduce((sum, { request }) => sum + request.message.length, 0)
        const system = requests.reduce((sum, { request }) => sum + request.system.length, 0)
        let inputTokens = (message + system) * this.#ratios.input
        if (service !== undefined && requests.length > 0) {
            const step = Math.max(1, Math.floor(requests.length / MOST_COUNTED))
            const counted = requests.filter((_, index) => index % step === 0)
            let tokens = 0
            let characters = 0
            for (const { request } of counted) {
                tokens += await service.countTokens(request)
                characters += request.message.length + request.system.length
            }
            inputTokens = (message + system) * (tokens / characters)
        }
        const outputTokens = size * this.#ratios.output
        const most = requests.reduce((sum, { request }) => sum + request.mostTokens, 0)
        // The worst case of the cache: every request writes the instructions, and none reads them.
        const share = system / Math.max(1, message + system)
        const input =
            inputTokens * (1 - share) * prices.input + inputTokens * share * prices.cacheWrite
        // The expected case: half of the requests read the instructions from the cache.
        const half =
            inputTokens * (1 - share) * prices.input +
            (inputTokens * share * (prices.cacheWrite + prices.cacheRead)) / 2
        return {
            inputTokens: Math.round(inputTokens),
            outputTokens: Math.round(outputTokens),
            expected: (half + outputTokens * prices.output) / 1_000_000,
            most: (input + most * prices.output) / 1_000_000,
            isCounted: service !== undefined
        }
    }

    /**
     * Sends the requests that the limit of the month has room for. A piece
     * that waits for the first piece of its note stays: plan again after it.
     *
     * @returns the runs that the service has now, and the requests that wait
     */
    async send({ requests }: BatchPlan): Promise<{ runs: Run[]; waiting: number }> {
        const { monthlyLimit, recipe, now, makeId } = this.#options
        const sent: Run[] = []
        let waiting = 0
        for (const from of ['en', 'fr'] as const) {
            const own = requests.filter(({ plan, isLater }) => plan.from === from && !isLater)
            for (let start = 0; start < own.length; start += MOST_REQUESTS) {
                const wanted = own.slice(start, start + MOST_REQUESTS)
                const room = monthlyLimit - this.used()
                const whole = await this.price(wanted)
                // The whole price by the size of each request: the first ones that fit go.
                const perSize = (whole.expected * MARGIN) / Math.max(1, sizeWithFrame(wanted))
                const fitting: PlannedRequest[] = []
                let reserved = 0
                for (const request of wanted) {
                    const cost = perSize * sizeWithFrame([request])
                    if (reserved + cost > room) break
                    reserved += cost
                    fitting.push(request)
                }
                waiting += wanted.length - fitting.length
                if (fitting.length === 0) continue
                const id = makeId()
                const run: Run = {
                    id,
                    createdAt: now().toISOString(),
                    from,
                    to: from === 'en' ? 'fr' : 'en',
                    model: recipe.model,
                    recipe: recipeKey(recipe, from),
                    requests: fitting.map(({ plan }, index) => ({
                        customId: `${id}-${String(index)}`,
                        segments: plan.segments.map(({ noteId, parts }) => ({
                            noteId,
                            parts: parts.map(({ key }) => key)
                        }))
                    })),
                    reserved,
                    state: 'asked'
                }
                this.#write(run)
                const batch = await this.#service.create(
                    fitting.map(({ request }, index) => ({
                        ...request,
                        customId: `${id}-${String(index)}`
                    }))
                )
                const done: Run = { ...run, state: 'sent', batchId: batch.id }
                this.#write(done)
                sent.push(done)
            }
        }
        return { runs: sent, waiting }
    }

    /**
     * Finds a run that was asked and whose answer never came: the service has
     * it or not. A batch of the service that no run names, that is not older
     * than the run and has its number of requests, is the one.
     */
    async #find(run: Run): Promise<Run> {
        const named = new Set(this.runs().map(({ batchId }) => batchId))
        const batch = (await this.#service.list()).find(
            ({ id, createdAt, requests }) =>
                !named.has(id) &&
                requests === run.requests.length &&
                // The clocks of two machines differ.
                Date.parse(createdAt) >= Date.parse(run.createdAt) - 120_000
        )
        const found: Run =
            batch === undefined
                ? { ...run, state: 'lost' }
                : { ...run, state: 'sent', batchId: batch.id }
        this.#write(found)
        return found
    }

    /** Stores the results of every run that ended. It can stop and start again at any point. */
    async collect(): Promise<CollectReport> {
        const again = new Map<string, number>()
        let usage = NO_USAGE
        let price = 0
        let runs = 0
        let open = 0
        for (const stored of this.runs()) {
            let run = stored
            if (run.state === 'asked') run = await this.#find(run)
            if (run.state !== 'sent' || run.batchId === undefined) continue
            const state = await this.#service.retrieve(run.batchId)
            if (!state.ended) {
                open += 1
                continue
            }
            const result = await this.#collectRun(run, run.batchId, again)
            runs += 1
            price += result.price
            usage = added(usage, result.usage)
        }
        return { runs, open, price, usage, again }
    }

    async #collectRun(
        run: Run,
        batchId: string,
        again: Map<string, number>
    ): Promise<{ price: number; usage: Usage }> {
        const { store } = this.#options
        const byId = new Map(run.requests.map((request) => [request.customId, request]))
        const results: Record<string, number> = {}
        const translations = new Map<string, PartTranslation[]>()
        const failed: { noteId: string; text: string; reason: string }[] = []
        let usage = NO_USAGE
        const fail = (request: StoredRequest, reason: string): void => {
            for (const { noteId, parts } of request.segments) {
                for (const text of parts) failed.push({ noteId, text, reason })
            }
        }
        const count = (reason: string): void => {
            results[reason] = (results[reason] ?? 0) + 1
            if (reason !== 'good') again.set(reason, (again.get(reason) ?? 0) + 1)
        }
        for await (const result of this.#service.results(batchId)) {
            const request = byId.get(result.customId)
            // A result of another run: the batch that was found is not the one of this run.
            if (request === undefined) continue
            byId.delete(result.customId)
            if (result.type === 'failed') {
                count(result.reason)
                // A batch that expired costs nothing and says nothing of the text: it is no attempt.
                if (!result.again) fail(request, result.reason)
                continue
            }
            usage = added(usage, result.usage)
            if (result.stopReason !== 'end_turn') {
                count(result.stopReason)
                fail(request, result.stopReason)
                continue
            }
            let answers: Map<string, Map<number, string>>
            try {
                answers = readAnswer(planOf(run, request), result.text)
            } catch (error) {
                if (!(error instanceof AnswerError)) throw error
                count('not readable')
                fail(request, error.message)
                continue
            }
            count('good')
            for (const { noteId, parts } of request.segments) {
                const texts = answers.get(noteId)
                const list = translations.get(noteId) ?? []
                for (const [index, source] of parts.entries()) {
                    const text = texts?.get(index)
                    if (text === undefined) {
                        again.set('a part is missing', (again.get('a part is missing') ?? 0) + 1)
                        failed.push({ noteId, text: source, reason: 'the answer has no such part' })
                    } else list.push({ source, text, recipe: run.recipe, by: 'model' })
                }
                translations.set(noteId, list)
            }
        }
        for (let left = byId.size; left > 0; left -= 1) count('no result')
        for (const [noteId, list] of translations) {
            store.write(withTexts(store.record(noteId, run.from, run.to), undefined, list))
        }
        this.#addFailures(run.to, failed)
        const price = priceOf(run.model, usage)
        // The last write: a stop before it makes the collection again, with the same result.
        this.#write({ ...run, state: 'collected', price, usage, results })
        return { price, usage }
    }

    #addFailures(
        to: Language,
        failed: readonly { noteId: string; text: string; reason: string }[]
    ): void {
        if (failed.length === 0) return
        const failures = this.#failures()
        for (const { noteId, text, reason } of failed) {
            const key = failureKey(noteId, to, text)
            failures[key] = { count: (failures[key]?.count ?? 0) + 1, reason }
        }
        writeWhole(this.#failuresFile, `${JSON.stringify(failures)}\n`)
    }

    /**
     * Makes the translated text of each note whose parts are all there, and
     * checks it. A part with wrong marks and the parts on a line that the check
     * refuses lose their translation: the next plan sends them again.
     */
    finish(notes: readonly SourceNote[]): Finished[] {
        const { store, recipe } = this.#options
        return notes.map((note) => {
            const cut = cutNote(note)
            const shared = store.record(SHARED_ID, note.from, note.to)
            const record = store.record(note.id, note.from, note.to)
            const work = workFor(note, cut, record, shared, recipe)
            if (work.missing.length > 0) return { note, record }
            const key = translationKey(note, recipe)
            if (record.key === key && record.state === 'shown') {
                return { note, record, text: cut.restore(work.texts) }
            }
            const result = this.#judge(note, cut, work.texts)
            const isHand = new Set(
                record.parts.filter((part) => part.by === 'hand').map((part) => part.source)
            )
            const bad = result.bad.filter((text) => !isHand.has(text))
            const next: TranslationRecord = {
                ...withTexts(record, cut, sharedOf(cut, shared.parts)),
                key,
                state: result.findings.length > 0 ? 'refused' : 'shown',
                findings: result.findings
            }
            if (result.findings.length === 0) {
                store.write(next)
                store.writeText(note, result.text)
                return { note, record: next, text: result.text }
            }
            this.#addFailures(
                note.to,
                bad.map((text) => ({
                    noteId: note.id,
                    text,
                    reason: result.findings[0] ?? 'refused'
                }))
            )
            const failures = this.#failures()
            const left = {
                ...next,
                // The last translation of a part that failed too often stays: a person looks at it.
                parts: next.parts.filter(
                    ({ source }) =>
                        !bad.includes(source) ||
                        (failures[failureKey(note.id, note.to, source)]?.count ?? 0) >=
                            MOST_ATTEMPTS
                )
            }
            store.write(left)
            return { note, record: left, text: result.text }
        })
    }

    #judge(
        note: SourceNote,
        cut: CutNote,
        texts: ReadonlyMap<number, string>
    ): { text: string; findings: string[]; bad: string[] } {
        const bad: string[] = []
        const findings: string[] = []
        for (const { index, key } of cut.parts) {
            try {
                cut.checkPart(index, texts.get(index) ?? '')
            } catch (error) {
                if (!(error instanceof PartError)) throw error
                bad.push(key)
                findings.push(error.message)
            }
        }
        if (findings.length > 0) return { text: '', findings, bad }
        const text = cut.restore(texts)
        const all = checkTranslation({
            source: note.text,
            result: text,
            from: note.from,
            to: note.to,
            kind: note.kind,
            ...(note.noteType === undefined ? {} : { noteType: note.noteType })
        })
        if (!isRefused(all)) return { text, findings: [], bad }
        const lines = cut.partsByLine(texts)
        const refused = all.filter(({ level }) => level === 'refuse')
        for (const { rule, where, message } of refused) {
            findings.push(`${rule}: ${where}: ${message}`)
            const line = Number(/result line (\d+)/u.exec(where)?.[1] ?? Number.NaN)
            for (const index of lines.get(line) ?? []) {
                const source = cut.parts[index]?.key
                if (source !== undefined) bad.push(source)
            }
        }
        // No line names a part: the whole note goes again.
        return { text, findings, bad: bad.length > 0 ? bad : cut.parts.map((part) => part.key) }
    }
}

/** The shared translations that a note uses, so that its record holds the whole note. */
function sharedOf(cut: CutNote, shared: readonly PartTranslation[]): PartTranslation[] {
    const keys = new Set(cut.parts.map(({ key }) => key))
    return shared.filter(({ source }) => keys.has(source))
}

/** The characters of requests with what stands around each: for the share of a price. */
function sizeWithFrame(requests: readonly PlannedRequest[]): number {
    return requests.reduce((sum, { size }) => sum + size + 1500, 0)
}

/** The plan of a stored request, as far as the reader of the answer needs it. */
function planOf(run: Run, request: StoredRequest): RequestPlan {
    return {
        from: run.from,
        to: run.to,
        segments: request.segments.map(({ noteId, parts }) => ({
            noteId,
            title: '',
            parts: parts.map((key, index) => ({ index, kind: 'text' as const, text: '', key }))
        }))
    }
}
