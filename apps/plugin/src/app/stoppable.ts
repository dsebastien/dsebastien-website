import type { Device } from '../publishing/ports.ts'

// The quiet check after a deploy (issue 232, item 4b, S4, decision of the
// author of 2026-12-12) blocks nothing: an action of the author stops it at
// once and goes first. The check reads the device through these ports: each
// call first looks whether a stop was asked. A stopped check leaves no half
// state: once it begins to save its stored state, it runs to its end, and
// before that it has written nothing.

/** The error of a check that an action of the author stopped. No failure: nothing is shown. */
export class CheckStopped extends Error {
    constructor() {
        super('the check was stopped: an action of the author goes first')
        this.name = 'CheckStopped'
    }
}

/** The stop of one quiet check. */
export class CheckStop {
    #saving = false

    constructor(readonly signal: AbortSignal) {}

    /** True when a stop was asked and the check has not begun to save. */
    get stopped(): boolean {
        return this.signal.aborted && !this.#saving
    }

    /** Throws `CheckStopped` when a stop was asked and the check has not begun to save. */
    check(): void {
        if (this.stopped) {
            throw new CheckStopped()
        }
    }

    /**
     * The device of the check: its reads stop when a stop was asked; its
     * lock is not taken after a stop; the first save of its stored state
     * makes it run to its end.
     */
    device(device: Device): Device {
        const stop = (): void => {
            this.check()
        }
        const { local } = device
        const save = local.saveCheckState?.bind(local)
        return {
            ...device,
            vault: stoppable(device.vault, stop),
            renames: stoppable(device.renames, stop),
            store: stoppable(device.store, stop),
            attachments: stoppable(device.attachments, stop),
            noteTypes: stoppable(device.noteTypes, stop),
            local: {
                ...local,
                lock: async (holder) => {
                    stop()
                    return await local.lock(holder)
                },
                ...(save === undefined
                    ? {}
                    : {
                          saveCheckState: async (name, text) => {
                              stop()
                              this.#saving = true
                              await save(name, text)
                          }
                      })
            }
        }
    }
}

/** A port whose every call first runs `stop`; the vault of `forRun()` too. */
function stoppable<T extends object>(port: T, stop: () => void): T {
    return new Proxy(port, {
        get(target, key) {
            const value: unknown = Reflect.get(target, key)
            if (typeof value !== 'function') {
                return value
            }
            return (...args: unknown[]): unknown => {
                stop()
                const result: unknown = Reflect.apply(value, target, args)
                return key === 'forRun' && typeof result === 'object' && result !== null
                    ? stoppable(result, stop)
                    : result
            }
        }
    })
}
