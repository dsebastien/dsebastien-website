import { toCanonicalJson } from './canonical.ts'
import { isPropertyName, isTopicTag, isVaultPath } from './configuration.ts'
import { isNamePattern } from './glob.ts'
import { sha256Hex } from './hash.ts'
import { parseJson } from './json.ts'
import { isCanonicalName } from './note-types.ts'
import { compareCodePoints, sortByCodePoint } from './order.ts'
import { isCanonicalTime, isFace, isOneLine } from './run.ts'
import type { Face } from './run.ts'

// The log of the edits of the guards and their proposals: `edits.json` of the
// content store (issue 42, decisions R69). The rules are in
// `documentation/Canonical Form.md`, section "The edits of the guards". The
// Rust twin is `cli/src/edits.rs`. Change both in the same commit.

/** The path of the log in the content store. */
export const EDITS_FILE = 'edits.json'

/**
 * The edits of the guards: two that make the guards stricter, two that make
 * them looser, the two edits of the noindex folders (R114), which change
 * the signals of the next deploy only, and the three edits of the home topics
 * (R153), which change the home page of the next deploy only, and the two
 * edits of the name patterns (R175) and the two edits of the excluded note
 * types (R176), which are guards as the deny list is, and the two edits of
 * the third-party note types (R179) and the two edits of the
 * all-rights-reserved note types (R182), which change the content class of
 * the pages of the next deploy only, and the two edits of the private
 * properties (R218), which change what the pages of the next deploy show.
 */
export const EDIT_ACTIONS = [
    'deny',
    'allow',
    'ignore',
    'unignore',
    'noindex',
    'index',
    'topic',
    'untopic',
    'raise',
    'pattern',
    'unpattern',
    'type',
    'untype',
    'thirdparty',
    'unthirdparty',
    'reserved',
    'unreserved',
    'hide',
    'show'
] as const
export type EditAction = (typeof EDIT_ACTIONS)[number]

/** The actions as a text for a message: `deny, allow and ignore`, or `deny, allow or ignore` (the last one with `or`). */
export function actionsText(last: 'and' | 'or'): string {
    const first = EDIT_ACTIONS.slice(0, -1)
    return `${first.join(', ')} ${last} ${EDIT_ACTIONS.slice(-1).join('')}`
}

/** The states of an event. */
export const EDIT_STATES = ['applied', 'proposed', 'confirmed', 'rejected'] as const
export type EditState = (typeof EDIT_STATES)[number]

/** One event of the log. It is never changed and never removed. */
// A type alias, not an interface: the canonical form takes any object of data.
export type EditEvent = {
    readonly action: EditAction
    /** The name of the device of the run. */
    readonly device: string
    readonly face: Face
    /** 16 small hexadecimal digits of the SHA-256 of the event without `id`, in the canonical form. */
    readonly id: string
    /** The folder (`deny`, `allow`, `noindex`, `index`), the vault path of the note or of the canvas (`ignore`, `unignore`), the tag (`topic`, `untopic`, `raise`), or the name pattern (`pattern`, `unpattern`), or the canonical name of the note type (`type`, `untype`, `thirdparty`, `unthirdparty`, `reserved`, `unreserved`), or the name of the property (`hide`, `show`). */
    readonly path: string
    /** For `confirmed` and `rejected`: the id of the proposal. */
    readonly proposal?: string
    /**
     * For `proposed` and `confirmed` of `deny`: the vault paths of the
     * published entries, not in `removes`, that use an attachment that the
     * edit puts under the guard (R69, review round 2), sorted. No key when
     * there is none.
     */
    readonly affects?: readonly string[]
    /** For `proposed` and `confirmed`: the vault paths of the manifest entries that the edit takes away, sorted. No key when there is none. */
    readonly removes?: readonly string[]
    readonly state: EditState
    readonly time: string
}

/** `edits.json` as data. */
// A type alias, not an interface: the canonical form takes any object of data.
export type EditsLog = {
    /**
     * The hash of `configuration.json` at the last publication (issue 108):
     * the plan says when the file changed since, also by hand. No key in a
     * log that no publication wrote since this key exists.
     */
    readonly configuration?: string
    /** The events, in the order in which they were written. */
    readonly edits: readonly EditEvent[]
    /** How many events of `edits` a publication showed. */
    readonly published: number
}

/** The log of a content store without `edits.json`. */
export const NO_EDITS: EditsLog = { edits: [], published: 0 }

/**
 * True for an edit that is always a proposal from this face: an `allow`, an
 * `unpattern` (R175), an `untype` (R176) and an `unignore` from every face (R69,
 * decision 1), and an `index` of an agent, the face `mcp-server` (R114, decision 2).
 */
export function isAlwaysProposed(action: EditAction, face: Face): boolean {
    return (
        action === 'allow' ||
        action === 'unignore' ||
        action === 'unpattern' ||
        action === 'untype' ||
        (action === 'index' && face === 'mcp-server')
    )
}

/** True for an edit of the list `noindexFolders` of the configuration (R114). */
export function isNoindexEdit(action: EditAction): boolean {
    return action === 'noindex' || action === 'index'
}

/**
 * True for an edit of the list `homeTopics` of the configuration (R153):
 * `topic` adds a tag at its end, `untopic` removes it, and `raise` moves it
 * one place up.
 */
export function isTopicEdit(action: EditAction): action is 'topic' | 'untopic' | 'raise' {
    return action === 'topic' || action === 'untopic' || action === 'raise'
}

/** True for an edit of the list `namePatterns` of the configuration (R175): `pattern` adds a pattern at its end, `unpattern` removes it. */
export function isPatternEdit(action: EditAction): action is 'pattern' | 'unpattern' {
    return action === 'pattern' || action === 'unpattern'
}

/**
 * True for an edit of the list `excludedNoteTypes` of the configuration
 * (R176): `type` adds a note type at its end, `untype` removes it.
 */
export function isTypeEdit(action: EditAction): action is 'type' | 'untype' {
    return action === 'type' || action === 'untype'
}

/**
 * True for an edit of the list `thirdPartyNoteTypes` of the configuration
 * (R179): `thirdparty` adds a note type at its end, `unthirdparty` removes it.
 * It is no guard: it applies at once, and it takes nothing away.
 */
export function isThirdPartyEdit(action: EditAction): action is 'thirdparty' | 'unthirdparty' {
    return action === 'thirdparty' || action === 'unthirdparty'
}

/**
 * True for an edit of the list `allRightsReservedNoteTypes` of the
 * configuration (R182): `reserved` adds a note type at its end, `unreserved`
 * removes it. It is no guard: it applies at once, and it takes nothing away.
 */
export function isReservedEdit(action: EditAction): action is 'reserved' | 'unreserved' {
    return action === 'reserved' || action === 'unreserved'
}

/**
 * True for an edit of a list of a content class (R179, R182): only the card of
 * the publication center writes it, never an agent or the command line program.
 */
export function isClassEdit(action: EditAction): boolean {
    return isThirdPartyEdit(action) || isReservedEdit(action)
}

/**
 * True for an edit of the list `privateProperties` of the configuration
 * (R218): `hide` adds the name of a property at its end, `show` removes it.
 * It is no guard: it applies at once, and it takes no page away. Only the
 * card of the publication center writes it, as an edit of a content class.
 */
export function isPropertyEdit(action: EditAction): action is 'hide' | 'show' {
    return action === 'hide' || action === 'show'
}

/** True for an edit of the guard of one file: the ignore property of a note, or the ignored paths for a canvas (R129). */
export function isNoteEdit(action: EditAction): boolean {
    return action === 'ignore' || action === 'unignore'
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The id of an event: 16 small hexadecimal digits of the SHA-256 of its canonical form without `id`. */
export function eventId(event: Omit<EditEvent, 'id'>): string {
    const { id: _id, ...rest } = event as EditEvent
    return sha256Hex(toCanonicalJson(rest)).slice(0, 16)
}

/**
 * Makes an event with its id. `removes` and `affects` are sorted by path,
 * each path one time, and an empty list has no key.
 */
export function makeEvent(fields: {
    readonly action: EditAction
    readonly affects?: readonly string[]
    readonly device: string
    readonly face: Face
    readonly path: string
    readonly proposal?: string
    readonly removes?: readonly string[]
    readonly state: EditState
    readonly time: string
}): EditEvent {
    const { affects, removes, proposal, ...rest } = fields
    const sorted = sortByCodePoint([...new Set(removes ?? [])])
    const affected = sortByCodePoint([...new Set(affects ?? [])])
    const event = {
        ...rest,
        ...(affected.length === 0 ? {} : { affects: affected }),
        ...(proposal === undefined ? {} : { proposal }),
        ...(sorted.length === 0 ? {} : { removes: sorted })
    }
    return { ...event, id: eventId(event) }
}

/** The keys that an event can have. */
const EVENT_KEYS = new Set([
    'action',
    'affects',
    'device',
    'face',
    'id',
    'path',
    'proposal',
    'removes',
    'state',
    'time'
])

/** The form of an id of an event. */
const EVENT_ID = /^[0-9a-f]{16}$/u

/** The form of the hash of a text: `sha256:` and 64 small hexadecimal digits. */
const TEXT_HASH = /^sha256:[0-9a-f]{64}$/u

/** The message of a log that is not valid: it names the file. */
function notValid(reason: string): Error {
    return new Error(
        `${EDITS_FILE} of the content store is not valid: ${reason}. No run is possible until it is corrected`
    )
}

/**
 * Reads the log from the text of its file, strictly, in the order of checks
 * of the Rust twin and with its texts. A content store without the file has
 * no event. It throws, with a message that names the file, when the text is
 * not a valid log: `published` above the number of events, an `id` that is
 * not the hash of its event, or a decision of a proposal that is not an
 * earlier proposal that no other event decided.
 */
export function parseEdits(text: string | undefined): EditsLog {
    if (text === undefined) {
        return NO_EDITS
    }
    let value: unknown
    try {
        value = parseJson(text)
    } catch {
        throw notValid('it is not JSON')
    }
    if (!isRecord(value) || Object.keys(value).length !== ('configuration' in value ? 3 : 2)) {
        throw notValid(
            'it must be an object with exactly "edits" and "published", and "configuration" when it has one'
        )
    }
    const { configuration, edits, published } = value
    if (!Array.isArray(edits)) {
        throw notValid('"edits" must be a list of events')
    }
    if (typeof published !== 'number' || !Number.isSafeInteger(published) || published < 0) {
        throw notValid('"published" must be a whole number from 0')
    }
    if (
        configuration !== undefined &&
        !(typeof configuration === 'string' && TEXT_HASH.test(configuration))
    ) {
        throw notValid('"configuration" must be "sha256:" and 64 small hexadecimal digits')
    }
    const events: EditEvent[] = []
    // The proposals that no event decided yet, by their ids.
    const open = new Map<string, EditEvent>()
    for (const [index, item] of (edits as unknown[]).entries()) {
        const place = String(index + 1)
        const event = readEvent(item, (why) => {
            throw notValid(`the event ${place} ${why}`)
        })
        if (event.proposal !== undefined) {
            const proposal = open.get(event.proposal)
            if (proposal === undefined) {
                throw notValid(
                    `the event ${place} decides "${event.proposal}", which is not an earlier proposal that no other event decided`
                )
            }
            if (proposal.action !== event.action || proposal.path !== event.path) {
                throw notValid(`the event ${place} has another action or path than its proposal`)
            }
            open.delete(event.proposal)
        }
        if (event.state === 'proposed') {
            open.set(event.id, event)
        }
        events.push(event)
    }
    if (published > events.length) {
        throw notValid(
            `"published" is ${String(published)}, above the number of events (${String(events.length)})`
        )
    }
    return {
        ...(typeof configuration === 'string' ? { configuration } : {}),
        edits: events,
        published
    }
}

/**
 * A list `removes` or `affects` of an event: vault paths, sorted, each one
 * time, not empty. `undefined` when the event has no such key. `refuse`
 * throws with the reason.
 */
function pathListOf(
    value: unknown,
    key: 'removes' | 'affects',
    allowed: boolean,
    which: string,
    refuse: (why: string) => never
): string[] | undefined {
    if (value === undefined) {
        return undefined
    }
    if (!allowed) {
        return refuse(`has a list "${key}", which only ${which} have`)
    }
    if (
        !Array.isArray(value) ||
        value.length === 0 ||
        !value.every(
            (one, at) =>
                typeof one === 'string' &&
                isVaultPath(one) &&
                (at === 0 || compareCodePoints(String(value[at - 1]), one) < 0)
        )
    ) {
        return refuse(`has a list "${key}" that is not vault paths, each one time, sorted`)
    }
    return value as string[]
}

/** Reads one event, in the order of checks of the Rust twin. `refuse` throws with the reason. */
function readEvent(item: unknown, refuse: (why: string) => never): EditEvent {
    if (!isRecord(item)) {
        return refuse('is not an object')
    }
    // The first key in the order of the code points, as the Rust twin finds it.
    const other = sortByCodePoint(Object.keys(item)).find((key) => !EVENT_KEYS.has(key))
    if (other !== undefined) {
        return refuse(`has the key "${other}", which no event has`)
    }
    const required = (key: string): string => {
        const found = item[key]
        return typeof found === 'string' ? found : refuse(`has no text "${key}"`)
    }
    const action = required('action')
    const state = required('state')
    const path = required('path')
    const face = required('face')
    const device = required('device')
    const time = required('time')
    const id = required('id')
    if (!(EDIT_ACTIONS as readonly string[]).includes(action)) {
        return refuse(`has the action "${action}", which is not ${actionsText('or')}`)
    }
    if (!(EDIT_STATES as readonly string[]).includes(state)) {
        return refuse(
            `has the state "${state}", which is not applied, proposed, confirmed or rejected`
        )
    }
    const edit = action as EditAction
    const status = state as EditState
    // An edit of the home topics names a tag (R153).
    if (isTopicEdit(edit)) {
        if (!isTopicTag(path)) {
            return refuse('has a path that is not a tag of the home topics')
        }
    } else if (isPatternEdit(edit)) {
        // An edit of the name patterns names a pattern (R175).
        if (!isNamePattern(path)) {
            return refuse('has a path that is not a name pattern: it is empty or has a "/"')
        }
    } else if (isTypeEdit(edit) || isClassEdit(edit)) {
        // An edit of the excluded note types or of a class list names a note type (R176, R179, R182).
        if (!isCanonicalName(path)) {
            return refuse('has a path that is not the name of a note type')
        }
    } else if (isPropertyEdit(edit)) {
        // An edit of the private properties names a property (R218).
        if (!isPropertyName(path)) {
            return refuse('has a path that is not the name of a property')
        }
    } else if (
        // An ignore and an unignore guard a note, or a canvas by the list of ignored paths (R129).
        !isVaultPath(path) ||
        (isNoteEdit(edit) && !path.endsWith('.md') && !path.endsWith('.canvas'))
    ) {
        return refuse('has a path that is not the vault path of a folder, of a note or of a canvas')
    }
    if (!isFace(face)) {
        return refuse(`has the face "${face}", which is not a face of the tool`)
    }
    if (!isOneLine(device)) {
        return refuse('has a name of the device that is not one line of text')
    }
    if (!isCanonicalTime(time)) {
        return refuse('has a time that is not a real date and time in UTC, to the second')
    }
    if (status === 'applied' && isAlwaysProposed(edit, face)) {
        return refuse(
            edit === 'index'
                ? `is an index that applied from the face ${face}, but an index of an agent is always a proposal`
                : `is an ${edit} that applied, but such an edit is always a proposal`
        )
    }
    const decision = status === 'confirmed' || status === 'rejected'
    // Only the author decides a proposal, in the view (rule 7).
    if (decision && face !== 'plugin') {
        return refuse(
            `is a decision of the face "${face}": only the author decides a proposal, in the view (the face plugin)`
        )
    }
    const proposal = item['proposal']
    if (proposal === undefined && decision) {
        return refuse('decides no proposal: it has no "proposal"')
    }
    if (
        proposal !== undefined &&
        (!decision || typeof proposal !== 'string' || !EVENT_ID.test(proposal))
    ) {
        return refuse('has a "proposal" that is not the id of a proposal it decides')
    }
    const listed = status === 'proposed' || status === 'confirmed'
    // A change of the noindex folders takes no entry away (R114).
    if (isNoindexEdit(edit) && item['removes'] !== undefined) {
        return refuse('has a list "removes", which an edit of the noindex folders never has')
    }
    // Nor does a change of the home topics (R153).
    if (isTopicEdit(edit) && item['removes'] !== undefined) {
        return refuse('has a list "removes", which an edit of the home topics never has')
    }
    // Nor does a change of the third-party note types (R179).
    if (isThirdPartyEdit(edit) && item['removes'] !== undefined) {
        return refuse('has a list "removes", which an edit of the third-party note types never has')
    }
    // Nor does a change of the all-rights-reserved note types (R182).
    if (isReservedEdit(edit) && item['removes'] !== undefined) {
        return refuse(
            'has a list "removes", which an edit of the all-rights-reserved note types never has'
        )
    }
    // Nor does a change of the private properties (R218).
    if (isPropertyEdit(edit) && item['removes'] !== undefined) {
        return refuse('has a list "removes", which an edit of the private properties never has')
    }
    const removes = pathListOf(
        item['removes'],
        'removes',
        listed,
        'a proposal and a confirmation',
        refuse
    )
    const affects = pathListOf(
        item['affects'],
        'affects',
        listed && edit === 'deny',
        'a proposal and a confirmation of a deny',
        refuse
    )
    if (!EVENT_ID.test(id)) {
        return refuse('has no id of 16 small hexadecimal digits')
    }
    const event: EditEvent = {
        action: edit,
        ...(affects === undefined ? {} : { affects }),
        device,
        face,
        id,
        path,
        ...(typeof proposal === 'string' ? { proposal } : {}),
        ...(removes === undefined ? {} : { removes }),
        state: status,
        time
    }
    if (eventId(event) !== id) {
        return refuse(`has the id "${id}", which is not the hash of the event`)
    }
    return event
}

/** The text of the log, in the canonical form. */
export function editsText(log: EditsLog): string {
    return toCanonicalJson(log)
}

/** The log with one more event at its end. */
export function withEvent(log: EditsLog, event: EditEvent): EditsLog {
    return { ...log, edits: [...log.edits, event] }
}

/**
 * True when `configuration.json`, whose hash is `hash`, is not the file of
 * the last publication (issue 108): an edit by hand, or an edit of the tool
 * on top of one. False for a log with no such hash.
 */
export function configurationChanged(log: EditsLog, hash: string): boolean {
    return log.configuration !== undefined && log.configuration !== hash
}

/**
 * The log that a publication writes, or `undefined` when it writes none:
 * the events of the plan (`shown`) are marked as shown, and `configuration`
 * is the hash of the configuration that the plan read (issue 108). A log
 * with no hash yet gets one only with a commit that the publication makes
 * anyway (`commits`): an empty plan still commits nothing.
 */
export function logAfterPublication(
    log: EditsLog,
    shown: number,
    hash: string,
    commits: boolean
): EditsLog | undefined {
    const unchanged = log.configuration === undefined ? !commits : log.configuration === hash
    if (shown === 0 && unchanged) {
        return undefined
    }
    return { configuration: hash, edits: log.edits, published: log.published + shown }
}

/**
 * The log that a publication writes: the log of `logAfterPublication`, with
 * the events of the run at its end (R173): an applied `deny` of each folder
 * that the rename journals moved out of the deny list. No plan showed them,
 * so the next plan shows them.
 */
export function publicationLog(
    log: EditsLog,
    shown: number,
    hash: string,
    commits: boolean,
    events: readonly EditEvent[]
): EditsLog | undefined {
    const after = logAfterPublication(log, shown, hash, commits)
    if (events.length === 0) {
        return after
    }
    const base = after ?? {
        configuration: hash,
        edits: log.edits,
        published: log.published + shown
    }
    return { ...base, edits: [...base.edits, ...events] }
}

/**
 * The hash of the configuration after an edit of the tool that writes it
 * (issue 108): it follows the edit when the file was the one of the last
 * publication, so the plan shows the event and not a change by hand; else it
 * stays, and the change by hand stays visible.
 */
export function withConfiguration(log: EditsLog, before: string, after: string): EditsLog {
    return log.configuration === before ? { ...log, configuration: after } : log
}

/** The open proposals: each `proposed` event that no later event confirms or rejects, in the order of the log. */
export function openProposals(log: EditsLog): EditEvent[] {
    // A decision decides the last open proposal with its id: an equal
    // proposal can come again after a decision, with the same id.
    const open = new Map<string, number>()
    for (const [index, event] of log.edits.entries()) {
        if (event.state === 'proposed') {
            open.set(event.id, index)
        } else if (event.proposal !== undefined) {
            open.delete(event.proposal)
        }
    }
    const kept = new Set(open.values())
    return log.edits.filter((_event, index) => kept.has(index))
}

/** The events that no publication showed yet: the ones after the first `published` ones, in the order of the log. */
export function eventsSince(log: EditsLog): EditEvent[] {
    return log.edits.slice(log.published)
}
