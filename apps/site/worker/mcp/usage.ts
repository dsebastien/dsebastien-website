import { STEPS } from './limits.ts'
import { fieldsOf } from './schema.ts'

// The count of the use of the MCP server (issue 23, R210): one data point of
// Workers Analytics Engine for each call. It says which commands agents use and
// what they are refused, never what they look for: each text of a point comes
// from a closed list of the server but one, the name that the client gives.

/** Why a call was refused. The list is closed: the documentation has the meaning of each. */
export type Refusal =
    /** Too many requests of the client in a minute. */
    | 'rate-limit'
    /** The client used its share of the day. */
    | 'client-share'
    /** All the callers used the day. */
    | 'daily-limit'
    /** The HTTP request, the message or its version is wrong. */
    | 'request'
    /** The server has no such method or tool. */
    | 'unknown-name'
    /** A step or a parameter is wrong. */
    | 'input'
    /** The site has no such note, type or tag, or a reference found nothing. */
    | 'not-found'
    /** The call passes a limit of one call: its rows, its texts, its reads or the size of its answer. */
    | 'call-limit'

/** The methods that a data point names. `tools/call` is there as the name of its tool. */
const METHODS = ['tools/list', 'server/discover', 'initialize', 'ping'] as const

/** The tools that a data point names. */
const TOOL_NAMES = ['search', 'execute'] as const

/** A request that the server did not read, or a method or a tool that it does not have. */
const UNKNOWN = 'unknown'

/** Characters of the name of a client. */
const CLIENT_LENGTH = 40

const CLIENT_KEY = 'io.modelcontextprotocol/clientInfo'

/** A data point, as `writeDataPoint()` takes it. Its fields have no name: `documentation/Configuration.md` has the list. */
export interface DataPoint {
    readonly indexes: readonly [string]
    readonly blobs: readonly string[]
    readonly doubles: readonly number[]
}

/** The binding of a dataset of Workers Analytics Engine: what the server uses of it. */
export interface UsageDataset {
    writeDataPoint(point: DataPoint): unknown
}

/** A method or a tool of the server, from a text of the caller, which never goes on. */
function toolOf(method: string, params: Readonly<Record<string, unknown>>): string {
    return (
        (method === 'tools/call'
            ? TOOL_NAMES.find((name) => name === params['name'])
            : METHODS.find((name) => name === method)) ?? UNKNOWN
    )
}

/**
 * The name that a client gives itself: in each request of the current
 * revision, and only in `initialize` for an older one. It is a text of a
 * stranger: it keeps the letters, the digits and the signs of a name only, so
 * nothing that a terminal, a table, a formula or a page obeys.
 */
function clientOf(method: string, params: Readonly<Record<string, unknown>>): string {
    const info =
        fieldsOf(params['_meta'])?.[CLIENT_KEY] ??
        (method === 'initialize' ? params['clientInfo'] : undefined)
    const name = fieldsOf(info)?.['name']
    if (typeof name !== 'string') return ''
    const clean = name.replace(/[^\p{L}\p{Nd} ._/()-]/gu, '').trim()
    return Array.from(clean).slice(0, CLIENT_LENGTH).join('')
}

/** What one call was. The server fills it while it answers. */
export class CallUse {
    #tool = UNKNOWN
    #client = ''
    #commands: readonly string[] = []
    #result: 'answered' | 'refused' | 'failed' = 'answered'
    #reason: Refusal | '' = ''

    /** The message of the call. One with no id is a notification, whatever its method is. */
    message(id: unknown, method: string, params: Readonly<Record<string, unknown>>): void {
        this.#tool = id === undefined ? 'notification' : toolOf(method, params)
        this.#client = clientOf(method, params)
    }

    /**
     * The input of `execute`, before its check: the names that the server
     * knows, in their order. A name that it does not know stays out.
     */
    steps(input: unknown, known: { has(name: string): boolean }): void {
        const steps = fieldsOf(input)?.['steps']
        this.#commands = (Array.isArray(steps) ? steps.slice(0, STEPS) : []).flatMap((step) => {
            const name = fieldsOf(step)?.['command']
            return typeof name === 'string' && known.has(name) ? [name] : []
        })
    }

    /** The call was refused for a reason, or failed when there is none. */
    stopped(reason: Refusal | undefined): void {
        this.#result = reason === undefined ? 'failed' : 'refused'
        this.#reason = reason ?? ''
    }

    /** @param time the milliseconds of the call */
    dataPoint(time: number): DataPoint {
        return {
            // The key of the sampling: a flood of one kind never hides the others.
            indexes: [this.#tool],
            blobs: [this.#tool, this.#commands.join(','), this.#result, this.#reason, this.#client],
            doubles: [time]
        }
    }
}

/**
 * Writes the data point of a call. The host takes it at once and sends it
 * later. Nothing here can change, delay or stop the answer: no binding, a
 * throw or a write that does not end only loses the count.
 */
export function countUse(
    usage: UsageDataset | undefined,
    use: CallUse,
    time: number,
    report: (kind: string) => void
): void {
    const lost = (): void => {
        report('the use is not counted')
    }
    try {
        Promise.resolve(usage?.writeDataPoint(use.dataPoint(time))).catch(lost)
    } catch {
        lost()
    }
}
