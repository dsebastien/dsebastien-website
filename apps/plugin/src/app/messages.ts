// The messages of the publication center as the view and the notices show
// them (issue 106): the names in a message isolated from the text around
// them, and the buttons that lead out of an error. It imports no Obsidian.

import { REFUSED } from '../publishing/note-types.ts'
import { ConfirmationNotKnown, PushNotKnown } from '../publishing/ports.ts'
import { NO_NOTE_TYPES } from '../publishing/queue.ts'
import { StarterKitProblem, starterKitProblemOf } from './starter-kit.ts'

/** First strong isolate and pop directional isolate (Unicode bidirectional algorithm). */
const FSI = '⁨'
const PDI = '⁩'

/** A time in the canonical form: UTC, cut to the second (`canonicalTime`). */
const CANONICAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u

/**
 * A moment as the plugin shows it (issue 259): `YYYY-MM-DD HH:mm`, or the
 * clock alone (`HH:mm`), in local time on a 24-hour clock, whatever the
 * locale of the system. A time in the canonical form is read first; any
 * other text shows as it is.
 */
export function shownTime(
    moment: Date | string,
    part: 'date and time' | 'clock' = 'date and time'
): string {
    const date =
        typeof moment === 'string'
            ? CANONICAL_TIME.test(moment)
                ? new Date(moment)
                : undefined
            : moment
    if (date === undefined || Number.isNaN(date.getTime())) {
        return typeof moment === 'string' ? moment : 'an unknown time'
    }
    const two = (value: number): string => String(value).padStart(2, '0')
    const clock = `${two(date.getHours())}:${two(date.getMinutes())}`
    if (part === 'clock') {
        return clock
    }
    const year = String(date.getFullYear()).padStart(4, '0')
    return `${year}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${clock}`
}

/** The isolates and the embeddings of the bidirectional algorithm: U+202A to U+202E and U+2066 to U+2069. */
const CONTROLS = /[‪-‮⁦-⁩]/gu

/**
 * A name isolated from the text around it (U+2068 and U+2069). An isolate
 * or an embedding inside the name is shown as its code (`<U+2069>`): it
 * could end the isolation early, and the rest of the name would then
 * reorder the text around it.
 */
export function isolateName(name: string): string {
    const shown = name.replace(
        CONTROLS,
        (control) => `<U+${(control.codePointAt(0) ?? 0).toString(16).toUpperCase()}>`
    )
    return `${FSI}${shown}${PDI}`
}

/**
 * The text with each name between double quotes isolated from the text
 * around it (`isolateName`), as the rows of the view isolate their names: a
 * right-to-left mark in a file name never reorders the rest of the message.
 * A quote opens a name at the start of the text or after a space, a bracket
 * or a colon, and the name ends at the next quote that the end of the text,
 * a space or a punctuation mark follows. A name that is isolated already,
 * with no other isolate or embedding inside, stays as it is.
 */
export function isolateNames(text: string): string {
    return text.replace(
        /(^|[\s([{:])"([^"\n]*?)"(?=$|[\s.,;:!?)\]}])/gu,
        (_all, before: string, name: string) => {
            const inner = name.slice(1, -1)
            const isolated =
                name.length >= 2 &&
                name.startsWith(FSI) &&
                name.endsWith(PDI) &&
                inner.replace(CONTROLS, '') === inner
            return `${before}"${isolated ? name : isolateName(name)}"`
        }
    )
}

/** The program of the plugin, as a lock names it (`PROGRAM` of `node/device.ts`). */
const PLUGIN_PROGRAM = 'obsidian-plugin'

/** The programs that a lock names, as a message names them. */
const PROGRAM_NAMES: Readonly<Record<string, string>> = {
    [PLUGIN_PROGRAM]: 'the plugin',
    'command-line-program': 'the command line program'
}

/** The computer and the system of a run, as a lock names them. */
export interface Computer {
    readonly host?: string
    readonly system?: string
}

/**
 * What the confirmation of the removal of the lock says of the run that
 * holds it (issue 106): whether its process still runs here. A process of
 * WSL or of another computer cannot be seen from here.
 *
 * @param holder what the lock names (`lockHolderOf`), or `undefined` when there is no lock
 * @param runs true when a process with this number runs here
 * @param here the computer and the system of this run
 */
export function lockState(
    holder:
        | (Computer & {
              readonly command?: string
              readonly process?: number
              readonly program?: string
              readonly load?: string
          })
        | undefined,
    runs: (id: number) => boolean,
    here: Computer & { readonly process?: number; readonly load?: string }
): string {
    if (holder === undefined) {
        return 'There is no lock now.'
    }
    const command = holder.command === undefined ? 'a run' : `a run of ${holder.command}`
    // A run of a previous load of the plugin in this Obsidian: a reload
    // leaves it running, and no view shows it (issue 107).
    if (
        holder.program === PLUGIN_PROGRAM &&
        holder.process !== undefined &&
        holder.process === here.process &&
        holder.load !== undefined &&
        here.load !== undefined &&
        holder.load !== here.load &&
        holder.host?.toLowerCase() === here.host?.toLowerCase() &&
        holder.system === here.system
    ) {
        return `The lock was taken by ${command} of a previous load of the plugin, in this Obsidian (the process ${String(holder.process)}): after a reload of the plugin that run can still go on, with no view that shows it. Wait for its end, or restart Obsidian, which stops it.`
    }
    const program = PROGRAM_NAMES[holder.program ?? '']
    const run = program === undefined ? command : `${command} of ${program}`
    if (holder.process === undefined) {
        return `The lock was taken by ${run}, and it names no process: the tool cannot tell whether that run still runs.`
    }
    const id = String(holder.process)
    const named = holder.host !== undefined && holder.system !== undefined
    if (
        named &&
        (holder.host.toLowerCase() !== here.host?.toLowerCase() || holder.system !== here.system)
    ) {
        return `The lock was taken by ${run} in the process ${id} on ${holder.host ?? ''} (${holder.system ?? ''}), not on this computer: the tool cannot see whether that run still runs.`
    }
    return runs(holder.process)
        ? `The lock was taken by ${run} in the process ${id}, and a process with that number still runs here: that run can still hold it. Remove it only when you know that it stopped.`
        : `The lock was taken by ${run} in the process ${id}: no process with that number runs here; a run in WSL or on another computer cannot be seen.`
}

/** The buttons that lead out of an error of the publication center. */
export interface WaysOut {
    /** The settings of the device are wrong or missing. */
    readonly settings: boolean
    /** The copy is behind the content store, or has no configuration yet: a pull. */
    readonly pull: boolean
    /** A lock of the device stops the runs: its removal, after a confirmation. */
    readonly unlock: boolean
    /**
     * The state of the content store is not sealed (R104): the last commit
     * that the difference names, which a confirmation seals. No key for
     * another error.
     */
    readonly confirmState?: string
}

/** The buttons for an error, from its text. */
export function waysOut(error: string): WaysOut {
    const head = /confirm-state --head ([0-9a-f]{40}(?:[0-9a-f]{24})?)\b/u.exec(error)?.[1]
    return {
        settings:
            error.includes('settings of Vault Publish') ||
            error.includes('must be an absolute path') ||
            error.includes('is not the root of a git repository') ||
            error.includes('it is not a clone of the content store'),
        pull:
            error.includes('commit(s) behind the content store') ||
            error.includes('configuration.json in its last commit'),
        unlock: error.includes('a publication runs on this device, or one stopped halfway'),
        ...(head === undefined ? {} : { confirmState: head })
    }
}

/** The sentence of a step that would publish or change something: no failure of the note types writes anything. */
const STOPPED = 'This step stopped before it published or changed anything.'

/** The last sentence of a message whose cause only the technical text names. */
const DETAILS = 'If it fails again, the console of Obsidian shows the details.'

/**
 * The minutes of busy answers after which a message names the note that
 * Obsidian does not index (issue 219): the background checks go on, but the
 * author learns what he can do.
 */
export const LONG_WAIT_MINUTES = 10

/**
 * The seconds that a publication waits for the note types (issue 264, R177):
 * after them, each ticked note that Obsidian has still not indexed is left
 * out, and the others are published.
 */
export const PUBLICATION_WAIT_SECONDS = 60

/** Why a note is left out when Obsidian has not indexed it in time (issue 264). */
export const NOT_READY_REASON = 'Obsidian has not finished reading it.'

/**
 * The line of a note that a publication left out because Obsidian has not
 * indexed it in time (issue 264). True for the click, where the tick stays,
 * and for an agent, which has no tick.
 */
export function notReadyText(path: string): string {
    return `"${path}" was not published: ${NOT_READY_REASON} Try again in a moment.`
}

/** The line of a move that a publication left out whole, because Obsidian has not indexed one of its notes in time (issue 264). */
export function notReadyMoveText(from: string, to: string): string {
    return `"${to}" was not published as the new name of "${from}": ${NOT_READY_REASON} The old address stays live as it is. Try again in a moment.`
}

/** The line of a publication that waits for the index of Obsidian (issue 219, rule of issue 224). */
export const PUBLICATION_WAITS =
    'Waiting for Obsidian to finish indexing the notes, then the publication continues.'

/**
 * The line of a publication whose push was sent, but whose answer was lost,
 * while the center waits for the content store (issue 224).
 */
export const PUSH_WAITS =
    'The notes were sent, but the content store did not answer. Waiting for it, then the publication finishes. Nothing is published twice.'

/**
 * The message of a publication whose push has no known result (issue 224):
 * the content store did not answer, and the next check or publication asks
 * it again.
 */
export const PUSH_NOT_KNOWN =
    'The notes were sent, but the content store did not answer, so it is not known yet whether they arrived. The next check or publication asks it again and finishes the work. Nothing is published twice.'

/** The message of an unpublish whose push has no known result (issue 224). */
export const UNPUBLISH_NOT_KNOWN =
    'The unpublish was sent, but the content store did not answer, so it is not known yet whether it arrived. The next check or publication asks it again and finishes the work.'

/** The message of a takedown whose push has no known result (issue 224, business rule 16). */
export const TAKEDOWN_NOT_KNOWN =
    'The removal was sent, but the content store did not answer, so it is not known yet whether it arrived. The next check asks it again and finishes the work, and the next publication takes the notes off the site.'

/** The message of another change whose push has no known result (issue 224). */
export const CHANGE_NOT_KNOWN =
    'The change was sent, but the content store did not answer, so it is not known yet whether it arrived. The next check asks it again and finishes the work.'

/**
 * The message of a confirmation of the state whose push has no known result
 * (issue 224): the copy is as before, so the author confirms again.
 */
export const CONFIRMATION_NOT_KNOWN =
    'The confirmation was sent, but the content store did not answer, so it is not known yet whether it arrived. Nothing changed on this device: confirm the state again. If it arrived, Vault Publish asks you to pull first.'

/** The runs whose push can have no known result, as the messages name them. */
export type PushedRun = 'publication' | 'unpublish' | 'takedown' | 'change'

const NOT_KNOWN: Record<PushedRun, string> = {
    publication: PUSH_NOT_KNOWN,
    unpublish: UNPUBLISH_NOT_KNOWN,
    takedown: TAKEDOWN_NOT_KNOWN,
    change: CHANGE_NOT_KNOWN
}

/** A failure of a run of the publication center, with the kind of the run: the message names it. */
export class FailedRun extends Error {
    constructor(
        readonly run: PushedRun,
        cause: unknown
    ) {
        super(cause instanceof Error ? cause.message : 'the run failed', { cause })
    }
}

/**
 * The plain message of a push whose result is not known (issue 224), also of
 * a confirmation of the state, by the kind of its run (`change` when no `FailedRun` names it), and its
 * technical text for the console. `undefined` for every other error.
 */
export function pushNotKnownText(
    error: unknown
): { text: string; technical: string; busy: false } | undefined {
    const seen = new Set<unknown>()
    let run: PushedRun | undefined
    for (let current = error; current instanceof Error && !seen.has(current);) {
        if (current instanceof FailedRun) {
            run ??= current.run
        }
        if (current instanceof ConfirmationNotKnown) {
            return { text: CONFIRMATION_NOT_KNOWN, technical: current.message, busy: false }
        }
        if (current instanceof PushNotKnown) {
            return {
                text: NOT_KNOWN[run ?? 'change'],
                technical: current.message,
                busy: false
            }
        }
        seen.add(current)
        current = current.cause
    }
    return undefined
}

/**
 * The step whose question to the Starter Kit failed (issue 219): a check,
 * which reads only; a step that would publish or change something; or the
 * check after a run that succeeded, with the sentence that says so.
 */
export type FailedStep =
    | { readonly kind: 'check' }
    | { readonly kind: 'change' }
    | { readonly kind: 'after'; readonly done: string }

/**
 * The message for the author of a Starter Kit that gave no note types
 * (issue 219): what does not work, and what to do, with no technical text.
 * A step that would publish or change something says that it stopped
 * before it did; the check after a run that succeeded says that the run is
 * done. When Obsidian still indexed the notes after every retry (`busy`), a
 * check asks nothing of the author: the plugin checks again by itself.
 * `technical` is the text for the console. `undefined` for every other
 * error.
 */
export function starterKitText(
    error: unknown,
    step: FailedStep,
    long = false
): { text: string; technical: string; busy: boolean } | undefined {
    const messages: string[] = []
    const seen = new Set<unknown>()
    for (let current = error; current instanceof Error && !seen.has(current);) {
        seen.add(current)
        messages.push(current.message)
        current = current.cause
    }
    const kind = starterKitProblemOf(error)
    const unreadable = messages.some((message) => message.includes(REFUSED))
    if (kind === undefined && !unreadable && !messages.some((m) => m.includes(NO_NOTE_TYPES))) {
        return undefined
    }
    // The causes that the first message does not repeat.
    const technical = messages
        .filter((message, index) => index === 0 || !messages[0]?.includes(message))
        .join(' <- ')
    const busy = !unreadable && kind === 'busy'
    if (busy && long) {
        return { text: longWaitText(noteOf(error), step), technical, busy }
    }
    const [problem, action] = unreadable
        ? [
              'The Obsidian Starter Kit gave note types that Vault Publish cannot read.',
              `Update both plugins, then click Refresh. ${DETAILS}`
          ]
        : problemOf(kind, step, noteOf(error))
    const parts =
        step.kind === 'change'
            ? [problem, STOPPED, action]
            : step.kind === 'after'
              ? [step.done, problem, action]
              : [problem, action]
    return { text: parts.join(' '), technical, busy }
}

/** The note that a busy answer named, in this error or in its causes. */
function noteOf(error: unknown): string | undefined {
    const seen = new Set<unknown>()
    for (let current = error; current instanceof Error && !seen.has(current);) {
        seen.add(current)
        if (current instanceof StarterKitProblem) {
            return current.note
        }
        current = current.cause
    }
    return undefined
}

/** The message after `LONG_WAIT_MINUTES` of busy answers: the note, and what the author can do. */
function longWaitText(note: string | undefined, step: FailedStep): string {
    const minutes = String(LONG_WAIT_MINUTES)
    const problem =
        note === undefined
            ? `Obsidian has still not indexed all the notes after ${minutes} minutes, so the note types are not ready.`
            : `Obsidian has still not indexed the note "${note}" after ${minutes} minutes, so the note types are not ready.`
    const action =
        note === undefined
            ? 'Restart Obsidian if this stays'
            : 'Open the note in Obsidian so that it gets indexed, or exclude it from the publication'
    if (step.kind === 'change') {
        return `${problem} ${STOPPED} ${action}, then try again.`
    }
    const parts = [problem, `${action}.`, 'The lists refresh by themselves once it is indexed.']
    return (step.kind === 'after' ? [step.done, ...parts] : parts).join(' ')
}

/** What does not work, and what to do, for each kind of error of the Starter Kit, with the note of a busy answer. */
function problemOf(
    kind: ReturnType<typeof starterKitProblemOf>,
    step: FailedStep,
    note: string | undefined
): [problem: string, action: string] {
    switch (kind) {
        case 'busy':
            // The note that the busy answer names, when it names one (issue 260).
            return [
                note === undefined
                    ? 'The note types are not ready yet: Obsidian has not indexed all the notes.'
                    : `The note types are not ready yet: Obsidian has not indexed the note "${note}".`,
                step.kind === 'change'
                    ? 'Try again once the lists refresh by themselves.'
                    : 'The lists refresh by themselves when it is ready.'
            ]
        case 'not enabled':
            return [
                'The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types.',
                'Enable the plugin, then click Refresh.'
            ]
        case 'too old':
            return [
                'The Obsidian Starter Kit plugin is too old to give the note types.',
                'Update the plugin, then click Refresh.'
            ]
        default:
            return [
                'The Obsidian Starter Kit could not give the note types.',
                `Click Refresh to try again. ${DETAILS}`
            ]
    }
}

/**
 * A notice with a link that opens the report of the run (issue 265): the
 * text, a space, then the link. The click opens the report and never follows
 * the address of the link.
 */
export function noticeWithLink(
    doc: Document,
    text: string,
    link: string,
    onOpen: () => void
): DocumentFragment {
    const fragment = doc.createDocumentFragment()
    fragment.append(`${isolateNames(text)} `)
    const open = doc.createElement('a')
    open.textContent = link
    open.setAttribute('href', '#')
    open.addEventListener('click', (event) => {
        event.preventDefault()
        onOpen()
    })
    fragment.append(open)
    return fragment
}
