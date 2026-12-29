import type { Refusal } from './usage.ts'

// The faults that a caller of the MCP server reads (issue 23). A message is
// written by the server, for an agent: what is wrong and what to do. It holds
// no text of the caller and nothing of the inside. Any other error reaches the
// caller as "internal error" only.

/** A fault with a message for the caller. */
export abstract class Fault extends Error {
    /** Why the call was refused, for the count of the use. None: the server or the site failed. */
    abstract readonly reason: Refusal | undefined
}

/** The call is wrong, or passes a limit: the same call fails again. */
export class FaultOfCaller extends Fault {
    constructor(
        message: string,
        readonly reason: 'input' | 'not-found' | 'call-limit' = 'input'
    ) {
        super(message)
    }
}

/** The calls of the day are used up: the same call works again tomorrow. */
export class FaultOfDay extends Fault {
    constructor(
        message: string,
        readonly reason: 'client-share' | 'daily-limit'
    ) {
        super(message)
    }
}

/** The site cannot answer now: the same call can work later. */
export class FaultOfSite extends Fault {
    readonly reason = undefined
}
