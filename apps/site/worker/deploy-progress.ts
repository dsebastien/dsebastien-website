import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import {
    foldProgress,
    HISTORY_FILE,
    PROGRESS_VARIABLE,
    STOP_FILE,
    historyOf,
    historyText,
    progressLine,
    withDeploy
} from '@dsebastien-website/deploy-progress'
import type { ProgressEvent, StepId } from '@dsebastien-website/deploy-progress'

// The progress of a deploy (issue 231): the events of its steps, written to
// the standard output with a prefix and into the progress file of the device,
// and the stop request that the plugin makes with a file. The file is written
// by this process itself, so that the progress survives a reload of Obsidian,
// when nobody reads the output any more. A closed output never stops the
// deploy: its write is tried and forgotten.

/** The deploy was stopped at the request of the author, at a point where it can stop safely. */
export class StopRequested extends Error {
    constructor() {
        super('the deploy was stopped by the author, before the new version went online')
    }
}

export interface ProgressOptions {
    readonly now: () => Date
    /** Writes one line of the standard output. It can throw (a closed pipe). */
    readonly write: (line: string) => void
    /** The progress file. Without it, events go to the output only. */
    readonly file?: string
    /** The file whose presence asks the deploy to stop. Without it, nothing stops it. */
    readonly stopFile?: string
    /** The file of the lengths of the steps of the last deploys, written when a deploy went live. */
    readonly historyFile?: string
    /** The least time between two counts of a step, in milliseconds. By default 1000. */
    readonly interval?: number
    /** Appends a line to the progress file. By default `appendFile`; a test gives a slow or failing one. */
    readonly append?: (file: string, text: string) => Promise<void>
}

async function exists(path: string): Promise<boolean> {
    return (await stat(path).catch(() => undefined)) !== undefined
}

/**
 * The options of the progress of this process from its environment: the
 * variable names the progress file, and the stop request and the history are
 * files beside it. Without the variable, events go to the output only.
 */
export function progressOptionsOf(
    environment: Readonly<Record<string, string | undefined>>,
    write: (line: string) => void,
    now: () => Date = () => new Date()
): ProgressOptions {
    const file = environment[PROGRESS_VARIABLE]
    if (file === undefined || file === '') {
        return { now, write }
    }
    const folder = dirname(file)
    return {
        now,
        write,
        file,
        stopFile: join(folder, STOP_FILE),
        historyFile: join(folder, HISTORY_FILE)
    }
}

/** True for a line of the build that names one page: the mark of its tree, inside a folder or last in it. */
function isPageLine(line: string): boolean {
    return line.includes('├─') || line.includes('└─')
}

/** How many pages of the build a text of whole lines tells: one line for each page, with the mark of its tree. */
export function pagesIn(text: string): number {
    return text.split('\n').filter(isPageLine).length
}

/**
 * The count of the pages of the build from the pieces of its output, which
 * can cut a line in two: the part after the last end of line waits for the
 * next piece, so that each line counts once.
 */
export class PageCounter {
    #pages = 0
    #rest = ''

    /** Adds a piece of the output, and gives the pages counted so far. */
    add(text: string): number {
        const lines = `${this.#rest}${text}`.split('\n')
        this.#rest = lines.pop() ?? ''
        this.#pages += lines.filter(isPageLine).length
        return this.#pages
    }

    /** The output ended: its last line counts too. */
    end(): number {
        if (isPageLine(this.#rest)) {
            this.#pages += 1
        }
        this.#rest = ''
        return this.#pages
    }
}

/** The lines of the error output of a build that name nothing that is not public. */
const PUBLIC_ERRORS =
    /^(?:\$ |\[(?:broken-notes|canvas|header-block|link-previews|noindex-folders|stats|store-catalog)\] |The redirect list: |FATAL ERROR: |# Fatal |<--- |error: script |\s*$)/u
/** A warning or an error of the logger of Astro. */
const LOGGED = /\[(?:WARN|ERROR)\]/u
/** The start of a line of the logger of Astro. */
const LOG_LINE = /^\d{2}:\d{2}:\d{2} /u

/**
 * The output of a build in a log that others can read (a build at Cloudflare,
 * issue 290). An error of the build can name a note or a file of the manifest,
 * so only the lines that are known to be public pass: of the error output, the
 * list above; of the standard output, every line but the warnings and errors
 * of the logger that are not of the checks of the site. The others are counted.
 */
export class PublicOutput {
    readonly #kind: 'text' | 'errors'
    #rest = ''
    #hiding = false
    /** The lines left out so far. */
    hidden = 0

    constructor(kind: 'text' | 'errors') {
        this.#kind = kind
    }

    #isPublic(written: string): boolean {
        const line = stripVTControlCharacters(written)
        if (this.#kind === 'errors') {
            return PUBLIC_ERRORS.test(line)
        }
        // The next lines of a warning belong to it.
        if (LOG_LINE.test(line) || LOGGED.test(line)) {
            this.#hiding = LOGGED.test(line) && !line.includes('] [site-checks] ')
        }
        return !this.#hiding
    }

    #shown(lines: readonly string[]): string {
        const shown = lines.filter((line) => this.#isPublic(line))
        this.hidden += lines.length - shown.length
        return shown.map((line) => `${line}\n`).join('')
    }

    /** Adds a piece of the output, and gives the whole lines of it to show. */
    add(text: string): string {
        const lines = `${this.#rest}${text}`.split('\n')
        this.#rest = lines.pop() ?? ''
        return this.#shown(lines)
    }

    /** The output ended: its last line. */
    end(): string {
        const rest = this.#rest
        this.#rest = ''
        return rest === '' ? '' : this.#shown([rest])
    }
}

export class DeployProgress {
    readonly #options: ProgressOptions
    readonly #events: ProgressEvent[] = []
    /** The writes to the file, one after the other. */
    #chain: Promise<void> = Promise.resolve()
    #takedown = false
    #saw = false
    #open: StepId | undefined
    #began = false
    #countAt = Number.NEGATIVE_INFINITY

    constructor(options: ProgressOptions) {
        this.#options = options
    }

    #emit(event: ProgressEvent): void {
        this.#events.push(event)
        try {
            this.#options.write(progressLine(event))
        } catch {
            // A closed pipe (a reload of Obsidian): the file goes on.
        }
        const { file } = this.#options
        if (file !== undefined) {
            const append = this.#options.append ?? appendFile
            // A write that fails is skipped: the files are a help, a deploy never fails for them.
            this.#chain = this.#chain
                .then(() => append(file, `${JSON.stringify(event)}\n`))
                .catch(() => undefined)
        }
    }

    #at(): string {
        return this.#options.now().toISOString()
    }

    /**
     * Starts a deploy: a new progress file. A stop request that is there is
     * kept: the plugin removes the request of an earlier deploy before it
     * starts this one, so a request now was asked for this deploy, before
     * its first step (issue 231).
     */
    async begin(takedown: boolean): Promise<void> {
        this.#began = true
        this.#takedown = takedown
        const { file } = this.#options
        try {
            if (file !== undefined) {
                await mkdir(dirname(file), { recursive: true })
                await writeFile(file, '')
            }
        } catch {
            // The files are a help: a deploy never fails for them.
        }
        this.#emit({ kind: 'begin', at: this.#at(), takedown })
    }

    /** The deploy holds a takedown that the arguments did not say (R16): it never stops. */
    markTakedown(): void {
        if (!this.#takedown) {
            this.#takedown = true
            this.#emit({ kind: 'takedown', at: this.#at() })
        }
    }

    /** A step starts. */
    start(step: StepId, total?: number): void {
        this.#open = step
        this.#countAt = Number.NEGATIVE_INFINITY
        this.#emit({
            kind: 'start',
            step,
            at: this.#at(),
            ...(total === undefined ? {} : { total })
        })
    }

    /** The step ends. */
    end(step: StepId): void {
        this.#emit({ kind: 'end', step, at: this.#at() })
        this.#open = undefined
    }

    /** Runs the work as a step. A work that throws leaves its step open: `finish` ends the deploy. */
    async step<T>(step: StepId, work: () => Promise<T>, total?: number): Promise<T> {
        this.start(step, total)
        const result = await work()
        this.end(step)
        return result
    }

    /**
     * Runs the work as a step inside the open one: the open step ends, the
     * work runs, and the open step starts again (its lengths add up).
     */
    async within<T>(step: StepId, work: () => Promise<T>, total?: number): Promise<T> {
        const open = this.#open
        if (open !== undefined) {
            this.end(open)
        }
        const result = await this.step(step, work, total)
        if (open !== undefined) {
            this.start(open)
        }
        return result
    }

    /** A count of the step. One a second at most, and the last one (done equals total) always. */
    count(step: StepId, done: number, total?: number): void {
        const time = this.#options.now().getTime()
        const last = total !== undefined && done >= total
        if (!last && time - this.#countAt < (this.#options.interval ?? 1000)) {
            return
        }
        this.#countAt = time
        this.#emit({
            kind: 'count',
            step,
            at: this.#at(),
            done,
            ...(total === undefined ? {} : { total })
        })
    }

    /**
     * True when the author asked to stop. The deploy of a removal stops as
     * any deploy (rule 16, issue 224): the next deploy removes again.
     */
    async stopRequested(): Promise<boolean> {
        const { stopFile } = this.#options
        return stopFile !== undefined && (await exists(stopFile))
    }

    /** A point where the deploy can stop safely: it throws `StopRequested` when the author asked. */
    async checkpoint(): Promise<void> {
        if (await this.stopRequested()) {
            if (!this.#saw) {
                this.#saw = true
                this.#emit({ kind: 'stopping', at: this.#at() })
            }
            // The stop is in the file before the deploy stops: the plugin reads it at once.
            await this.#chain
            throw new StopRequested()
        }
    }

    /**
     * Ends the deploy, with its result line as an object: a later load of the
     * plugin reads it from the file. A deploy that went live adds its step
     * lengths to the history.
     */
    async finish(ok: boolean, result?: Readonly<Record<string, unknown>>): Promise<void> {
        if (!this.#began) {
            return
        }
        this.#emit({
            kind: 'finish',
            at: this.#at(),
            ok,
            ...(result === undefined ? {} : { result })
        })
        await this.#chain
        const { historyFile, stopFile } = this.#options
        try {
            if (historyFile !== undefined && ok) {
                const before = historyOf(await readFile(historyFile, 'utf8').catch(() => undefined))
                const after = withDeploy(before, foldProgress(this.#events))
                if (after !== before) {
                    await mkdir(dirname(historyFile), { recursive: true })
                    await writeFile(historyFile, historyText(after))
                }
            }
            if (stopFile !== undefined) {
                await rm(stopFile, { force: true })
            }
        } catch {
            // The history is a help: a deploy never fails for it.
        }
    }
}
