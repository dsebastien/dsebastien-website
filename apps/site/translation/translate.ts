import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Runner, type BatchPlan, type Finished, type Price } from './batch.ts'
import { TranslationStore, type Recipe } from './cache.ts'
import { instructionsFor, INSTRUCTIONS_VERSION, type Word } from './instructions.ts'
import { networkService, readKey } from './service.ts'
import {
    publishedEntries,
    readPrivateProperties,
    readSource,
    type SourceEntry,
    type SourceNote
} from './source.ts'

// The command of the prototype. It reads the published text of the content
// store only, and writes into the folder of the translations only.
//
//   plan     what would be sent, and its price. Nothing leaves the machine.
//            With --count the service counts the tokens: that is free.
//   run      sends, waits, collects and checks, until nothing is missing.
//            Without --yes it says the price and stops before the sending.
//   collect  takes the results of the batches that ended, and checks them.
//   status   the batches and what the month used.

const HELP = `bun apps/site/translation/translate.ts <plan|run|collect|status>
  --content-store <folder>   a copy of the content store (read only)
  --translations <folder>    where the translations and the batches are kept
  --words <file>             the word list: [{ "en": …, "fr": … }]
  --sample <file>            only these notes: [{ "id": … }]. Without it: every note
  --env-file <file>          the file that holds NOTES_TRANSLATION_API_KEY
  --limit <dollars>          the most of one month
  --model <name>             default claude-sonnet-5-6
  --effort <low|medium|high> default medium
  --all                      also the notes that an older model or older instructions translated
  --count                    plan: count the tokens with the service
  --yes                      run: really send`

const say = (text: string): void => {
    process.stdout.write(`${text}\n`)
}

const WAIT_MS = 60_000
/** A long note needs two, and a part goes up to three times. */
const MOST_PASSES = 5

function required(value: string | undefined, name: string): string {
    if (value === undefined || value === '') throw new Error(`--${name} is missing\n\n${HELP}`)
    return value
}

async function readList<T>(file: string): Promise<T[]> {
    const data: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!Array.isArray(data)) throw new Error(`${file} holds no list`)
    return data as T[]
}

function effortOf(value: string): Recipe['effort'] {
    if (value === 'low' || value === 'medium' || value === 'high') return value
    throw new Error(`the effort "${value}" is not known`)
}

const dollars = (value: number): string => `$${value.toFixed(value < 1 ? 4 : 2)}`
const count = (value: number): string => value.toLocaleString('en-US')

function sayPlan({ requests, notes, characters, parts }: BatchPlan, price: Price): void {
    say(
        `notes: ${count(notes.send)} to send, ${count(notes.fresh)} ready, ${count(notes.older)} of an older recipe, ${count(notes.waiting)} in a batch, ${count(notes.stuck)} that failed too often`
    )
    say(
        `to send: ${count(requests.length)} requests, ${count(parts)} parts, ${count(characters)} characters`
    )
    say(
        `tokens: ${count(price.inputTokens)} in (${price.isCounted ? 'counted by the service' : 'from the characters'}), ${count(price.outputTokens)} out (from the characters)`
    )
    say(
        `price: ${dollars(price.expected)} expected, ${dollars(price.most)} when every answer takes all that it may`
    )
}

function sayFinished(finished: readonly Finished[]): number {
    const refused = finished.filter(({ record }) => record.state !== 'shown')
    say(
        `checked: ${count(finished.length - refused.length)} accepted, ${count(refused.length)} not`
    )
    for (const { note, record } of refused.slice(0, 40)) {
        say(`  ${record.state}: ${note.id}`)
        for (const finding of record.findings.slice(0, 4)) say(`    ${finding.slice(0, 300)}`)
    }
    return refused.length
}

async function readNotes(sample: string | undefined): Promise<SourceNote[]> {
    const [entries, privateProperties] = await Promise.all([
        publishedEntries(),
        readPrivateProperties()
    ])
    const ids =
        sample === undefined
            ? undefined
            : new Set((await readList<{ id: string }>(sample)).map(({ id }) => id))
    const wanted: SourceEntry[] = entries.filter(({ id }) => ids?.has(id) ?? true)
    if (ids !== undefined && wanted.length !== ids.size) {
        throw new Error(`${String(ids.size - wanted.length)} notes of the sample are not published`)
    }
    const notes: SourceNote[] = []
    for (const entry of wanted) notes.push(await readSource(entry, privateProperties))
    return notes
}

async function main(): Promise<number> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            'content-store': { type: 'string' },
            'translations': { type: 'string' },
            'words': { type: 'string' },
            'sample': { type: 'string' },
            'env-file': { type: 'string' },
            'limit': { type: 'string' },
            'model': { type: 'string', default: 'claude-sonnet-5-6' },
            'effort': { type: 'string', default: 'medium' },
            'all': { type: 'boolean', default: false },
            'count': { type: 'boolean', default: false },
            'yes': { type: 'boolean', default: false }
        }
    })
    const command = positionals[0] ?? ''
    if (!['plan', 'run', 'collect', 'status'].includes(command)) {
        say(HELP)
        return 2
    }
    const contentStore = resolve(required(values['content-store'], 'content-store'))
    const folder = resolve(required(values.translations, 'translations'))
    if (!existsSync(contentStore)) throw new Error('the content store is not there')
    if (`${folder}/`.startsWith(`${contentStore}/`) || folder.startsWith(`${contentStore}\\`)) {
        throw new Error('the translations never go into the content store')
    }
    process.env['CONTENT_STORE'] = contentStore
    const limit = Number(required(values.limit, 'limit'))
    if (!(limit > 0)) throw new Error('--limit is not a number of dollars')
    const words = await readList<Word>(required(values.words, 'words'))
    const needsService =
        (command === 'plan' && values.count) ||
        (command === 'run' && values.yes) ||
        command === 'collect'
    const recipe: Recipe = {
        model: values.model,
        effort: effortOf(values.effort),
        instructions: { en: instructionsFor('en', words), fr: instructionsFor('fr', words) }
    }
    let made = 0
    const runner = new Runner({
        store: new TranslationStore(folder),
        recipe,
        monthlyLimit: limit,
        now: () => new Date(),
        makeId: () => `r${Date.now().toString(36)}${String((made += 1))}`,
        ...(needsService ? { service: networkService(readKey(values['env-file'])) } : {})
    })
    const sayMonth = (): void => {
        say(`this month: ${dollars(runner.used())} of ${dollars(limit)}`)
    }
    if (command === 'status') {
        for (const { id, state, createdAt, requests, price, results } of runner.runs()) {
            say(
                `${id} ${state} ${createdAt} ${count(requests.length)} requests ${price === undefined ? '' : dollars(price)} ${results === undefined ? '' : JSON.stringify(results)}`
            )
        }
        sayMonth()
        return 0
    }
    const notes = await readNotes(values.sample)
    say(
        `${count(notes.length)} notes, model ${recipe.model}, effort ${recipe.effort}, instructions ${String(INSTRUCTIONS_VERSION)}, ${String(words.length)} words`
    )
    /** Takes what ended. True when a batch is still open. */
    const collect = async (): Promise<boolean> => {
        const { runs, open, price, usage, again } = await runner.collect()
        if (runs > 0) {
            say(
                `collected ${String(runs)} batches: ${dollars(price)}; tokens ${count(usage.input)} in, ${count(usage.cacheWrite)} written to the cache, ${count(usage.cacheRead)} read from it, ${count(usage.output)} out (${count(usage.thinking)} of thinking)`
            )
            for (const [reason, number] of again) say(`  again: ${reason}: ${String(number)}`)
        }
        return open > 0
    }
    if (command === 'collect') {
        const isOpen = await collect()
        const refused = sayFinished(runner.finish(notes))
        sayMonth()
        if (isOpen) say('a batch is still open: collect again later')
        return isOpen || refused > 0 ? 1 : 0
    }
    const first = runner.plan(notes, values.all)
    sayPlan(first, await runner.price(first.requests))
    sayMonth()
    if (command === 'plan') return 0
    if (!values.yes) {
        say('nothing is sent without --yes')
        return 0
    }
    for (let pass = 1; pass <= MOST_PASSES; pass += 1) {
        // What an earlier run left open comes first.
        while (await collect()) {
            say(`${new Date().toISOString()} a batch is open`)
            await Bun.sleep(WAIT_MS)
        }
        const finished = runner.finish(notes)
        const plan = runner.plan(notes, values.all && pass === 1)
        if (plan.requests.length === 0) {
            const refused = sayFinished(finished)
            sayMonth()
            return refused > 0 ? 1 : 0
        }
        const later = plan.requests.filter(({ isLater }) => isLater).length
        say(
            `pass ${String(pass)}: ${count(plan.requests.length - later)} requests${later > 0 ? `, and ${count(later)} pieces of long notes after them` : ''}`
        )
        const { runs, waiting } = await runner.send(plan)
        for (const { id, batchId = '' } of runs) say(`  sent ${id} as ${batchId}`)
        if (waiting > 0) {
            say(`  the limit of the month stops ${count(waiting)} requests: they go later`)
            if (runs.length === 0) break
        }
    }
    while (await collect()) await Bun.sleep(WAIT_MS)
    const refused = sayFinished(runner.finish(notes))
    sayMonth()
    return refused > 0 ? 1 : 0
}

try {
    process.exitCode = await main()
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
}
