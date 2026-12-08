// The messages of the publication center as the view and the notices show
// them (issue 106): the names in a message isolated from the text around
// them, and the buttons that lead out of an error. It imports no Obsidian.

import { REFUSED } from '../publishing/note-types.ts'
import { NO_NOTE_TYPES } from '../publishing/queue.ts'
import { starterKitProblemOf } from './starter-kit.ts'

/** First strong isolate and pop directional isolate (Unicode bidirectional algorithm). */
const FSI = '⁨'
const PDI = '⁩'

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

/** The sentence of every message of the Starter Kit: no failure of the note types writes anything. */
const STOPPED = 'This step stopped before it published or changed anything.'

/** The last sentence of a message whose cause only the technical text names. */
const DETAILS = 'If it fails again, the console of Obsidian shows the details.'

/**
 * The message for the author of a Starter Kit that gave no note types
 * (issue 219): what does not work, that nothing was written, and what to
 * do, with no technical text. `technical` is the text for the console.
 * `undefined` for every other error.
 */
export function starterKitText(error: unknown): { text: string; technical: string } | undefined {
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
    if (unreadable) {
        return {
            text: `The Obsidian Starter Kit gave note types that Vault Publish cannot read. ${STOPPED} Update both plugins, then click Refresh. ${DETAILS}`,
            technical
        }
    }
    switch (kind) {
        case 'busy':
            return {
                text: `The note types are not ready: Obsidian has not indexed all the notes yet. ${STOPPED} Wait a moment, then click Refresh.`,
                technical
            }
        case 'not enabled':
            return {
                text: `The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types. ${STOPPED} Enable the plugin, then click Refresh.`,
                technical
            }
        case 'too old':
            return {
                text: `The Obsidian Starter Kit plugin is too old to give the note types. ${STOPPED} Update the plugin, then click Refresh.`,
                technical
            }
        default:
            return {
                text: `The Obsidian Starter Kit could not give the note types. ${STOPPED} Click Refresh to try again. ${DETAILS}`,
                technical
            }
    }
}
