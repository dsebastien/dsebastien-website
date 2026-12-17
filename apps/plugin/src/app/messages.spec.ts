import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { noteTypesOf } from '../publishing/queue.ts'
import {
    isolateName,
    isolateNames,
    lockState,
    LONG_WAIT_MINUTES,
    noticeWithLink,
    shownTime,
    starterKitText,
    waysOut
} from './messages.ts'
import { StarterKitProblem } from './starter-kit.ts'

// The messages of the publication center in the view and the notices (issue
// 106). A right-to-left mark (U+200F) in an invented file name stands for a
// name that could reorder the message.

const RLM = '‏'

describe('the names of a message', () => {
    test('each quoted name is isolated from the text around it', () => {
        expect(
            isolateNames(
                `A new note changed after the check: "10 Garden/${RLM}One.md", "Two.md". Check them.`
            )
        ).toBe(
            `A new note changed after the check: "⁨10 Garden/${RLM}One.md⁩", "⁨Two.md⁩". Check them.`
        )
    })

    test('a name at the start, in brackets and at the end of the text', () => {
        expect(isolateNames('"A.md" moved ("B.md"): "C.md"')).toBe(
            '"⁨A.md⁩" moved ("⁨B.md⁩"): "⁨C.md⁩"'
        )
    })

    test('a name that is isolated already, a text with no name, and a lone quote stay', () => {
        expect(isolateNames('"⁨A.md⁩" stays')).toBe('"⁨A.md⁩" stays')
        expect(isolateNames('Check done: 3 new')).toBe('Check done: 3 new')
        expect(isolateNames('a "lone quote')).toBe('a "lone quote')
    })

    test('an isolate or an embedding inside a name cannot end the isolation: it is shown as its code', () => {
        expect(isolateNames('"A⁩B‮C.md" moved')).toBe('"⁨A<U+2069>B<U+202E>C.md⁩" moved')
        expect(isolateNames('"⁨A⁩⁩.md⁩" moved')).toBe(
            '"⁨<U+2068>A<U+2069><U+2069>.md<U+2069>⁩" moved'
        )
        expect(isolateName('A⁦B')).toBe('⁨A<U+2066>B⁩')
    })

    test('a quote inside a word opens no name', () => {
        expect(isolateNames('the 12" record and "A.md"')).toBe('the 12" record and "⁨A.md⁩"')
    })
})

describe('the confirmation of the removal of the lock', () => {
    const runs = (id: number): boolean => id === 41
    const here = { host: 'shed', system: 'windows' }
    const computer = { host: 'shed', system: 'windows' }

    test('says whether the process of the lock still runs here', () => {
        expect(lockState({ command: 'publish', process: 41, ...here }, runs, computer)).toBe(
            'The lock was taken by a run of publish in the process 41, and a process with that number still runs here: that run can still hold it. Remove it only when you know that it stopped.'
        )
        expect(lockState({ command: 'publish', process: 42, ...here }, runs, computer)).toBe(
            'The lock was taken by a run of publish in the process 42: no process with that number runs here; a run in WSL or on another computer cannot be seen.'
        )
    })

    test('a lock of another computer or system, or that names no computer, says so', () => {
        expect(
            lockState(
                { command: 'plan', process: 41, host: 'barn', system: 'linux' },
                runs,
                computer
            )
        ).toBe(
            'The lock was taken by a run of plan in the process 41 on barn (linux), not on this computer: the tool cannot see whether that run still runs.'
        )
        expect(lockState({ command: 'plan', process: 42 }, runs, computer)).toBe(
            'The lock was taken by a run of plan in the process 42: no process with that number runs here; a run in WSL or on another computer cannot be seen.'
        )
    })

    test('a lock of a previous load of the plugin in this process says that its run can still go on (issue 107)', () => {
        const thisLoad = { ...computer, process: 41, load: 'b2' }
        const plugin = { process: 41, ...here, program: 'obsidian-plugin' }

        expect(lockState({ command: 'publish', ...plugin, load: 'a1' }, runs, thisLoad)).toBe(
            'The lock was taken by a run of publish of a previous load of the plugin, in this Obsidian (the process 41): after a reload of the plugin that run can still go on, with no view that shows it. Wait for its end, or restart Obsidian, which stops it.'
        )
        // A run of this load, of another program, or with no load: as before.
        expect(lockState({ command: 'publish', ...plugin, load: 'b2' }, runs, thisLoad)).toBe(
            'The lock was taken by a run of publish of the plugin in the process 41, and a process with that number still runs here: that run can still hold it. Remove it only when you know that it stopped.'
        )
        expect(
            lockState(
                { command: 'publish', process: 41, ...here, program: 'command-line-program' },
                runs,
                thisLoad
            )
        ).toBe(
            'The lock was taken by a run of publish of the command line program in the process 41, and a process with that number still runs here: that run can still hold it. Remove it only when you know that it stopped.'
        )
    })

    test('a lock that names no process, and no lock', () => {
        expect(lockState({}, runs, computer)).toBe(
            'The lock was taken by a run, and it names no process: the tool cannot tell whether that run still runs.'
        )
        expect(lockState(undefined, runs, computer)).toBe('There is no lock now.')
    })
})

describe('the ways out of an error', () => {
    test('a missing or a wrong setting leads to the settings', () => {
        for (const error of [
            'Set the folder of the copy of the content store in the settings of Vault Publish',
            'The folder of the attachment storage must be an absolute path: "a"',
            'the copy of the content store is not the root of a git repository: /c',
            'the copy of the content store has no origin: it is not a clone of the content store: /c'
        ]) {
            expect(waysOut(error), error).toEqual({ settings: true, pull: false, unlock: false })
        }
    })

    test('a copy that is behind, or that has no configuration yet, leads to a pull, not to the settings', () => {
        for (const error of [
            'the copy of the content store is 2 commit(s) behind the content store: another device changed the content store since the last pull',
            'the copy of the content store has no configuration.json in its last commit: the folder is not the copy of the content store, or the content store has no configuration yet'
        ]) {
            expect(waysOut(error), error).toEqual({ settings: false, pull: true, unlock: false })
        }
    })

    test('a lock leads to its removal, and another error to nothing', () => {
        expect(
            waysOut(
                'a publication runs on this device, or one stopped halfway (the lock holds {"command":"plan"})'
            )
        ).toEqual({ settings: false, pull: false, unlock: true })
        expect(
            waysOut(
                'the copy of the content store has 1 commit(s) that the content store does not have'
            )
        ).toEqual({ settings: false, pull: false, unlock: false })
    })

    test('offers the confirmation of the state of the commit that a difference names (R104)', () => {
        const head = 'ab12'.repeat(10)
        expect(
            waysOut(
                `the content store has no sealed state yet: ... confirm the state of commit ${head} (the command confirm-state --head ${head} or the action of the publication center: only the author confirms, never an agent)`
            )
        ).toEqual({ settings: false, pull: false, unlock: false, confirmState: head })
    })
})

// The Starter Kit that gives no note types (issue 219): the view shows a
// plain message, and the technical text goes to the console only. The
// message depends on the step that asked: a check reads only, a step that
// would publish or change something stopped before it did, and the check
// after a run that succeeded says that the run is done.
describe('the message of a Starter Kit that gives no note types', () => {
    const STOPPED = 'This step stopped before it published or changed anything.'
    const NOT_READY =
        'The note types are not ready yet: Obsidian has not indexed all the notes. The lists refresh by themselves when it is ready.'
    const CHECK = { kind: 'check' } as const
    const CHANGE = { kind: 'change' } as const
    const AFTER = { kind: 'after', done: 'The publication is done.' } as const

    /** The error of `noteTypesOf` when the port throws this error. */
    async function failureOf(error: Error): Promise<unknown> {
        return await noteTypesOf({ recognize: () => Promise.reject(error) }, ['A.md']).catch(
            (caught: unknown) => caught
        )
    }

    test('a check that ends busy: the plain "not ready" line, with no call to action', async () => {
        const technical = 'the Obsidian Starter Kit plugin gave an error: Obsidian has not indexed'
        const error = await failureOf(new StarterKitProblem('busy', technical))

        const message = starterKitText(error, CHECK)

        expect(message?.text).toBe(NOT_READY)
        expect(message?.busy).toBe(true)
        expect(message?.technical).toContain(technical)
    })

    test('the check after a run that succeeded says that the run is done', async () => {
        const busy = await failureOf(new StarterKitProblem('busy', 'not indexed'))
        const missing = await failureOf(new StarterKitProblem('not enabled', 'not enabled'))

        expect(starterKitText(busy, AFTER)?.text).toBe(`The publication is done. ${NOT_READY}`)
        expect(starterKitText(missing, AFTER)?.text).toBe(
            'The publication is done. The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types. Enable the plugin, then click Refresh.'
        )
        for (const error of [busy, missing]) {
            expect(starterKitText(error, AFTER)?.text).not.toContain(STOPPED)
        }
    })

    test('a step that would publish or change something says that it stopped before', async () => {
        const busy = await failureOf(new StarterKitProblem('busy', 'not indexed'))

        expect(starterKitText(busy, CHANGE)?.text).toBe(
            `The note types are not ready yet: Obsidian has not indexed all the notes. ${STOPPED} Try again once the lists refresh by themselves.`
        )
        expect(starterKitText(busy, CHANGE)?.busy).toBe(true)
    })

    // A check postponed for a busy note names that note at once (issue 260).
    test('a busy answer that names a note: the line names it', async () => {
        const busy = await failureOf(
            new StarterKitProblem('busy', 'not indexed', 'Garden/Seed trays.md')
        )

        expect(starterKitText(busy, CHECK)?.text).toBe(
            'The note types are not ready yet: Obsidian has not indexed the note "Garden/Seed trays.md". The lists refresh by themselves when it is ready.'
        )
        expect(starterKitText(busy, CHANGE)?.text).toBe(
            `The note types are not ready yet: Obsidian has not indexed the note "Garden/Seed trays.md". ${STOPPED} Try again once the lists refresh by themselves.`
        )
    })

    // The background checks have an end for the author (issue 219): after a
    // long wait, the message names the note that Obsidian does not index.
    test('after a long wait, names the note that Obsidian has not indexed, and what to do', async () => {
        const busy = await failureOf(
            new StarterKitProblem('busy', 'not indexed', 'Garden/Seed trays.md')
        )
        const unnamed = await failureOf(new StarterKitProblem('busy', 'not indexed'))

        expect(starterKitText(busy, CHECK, true)?.text).toBe(
            `Obsidian has still not indexed the note "Garden/Seed trays.md" after ${String(LONG_WAIT_MINUTES)} minutes, so the note types are not ready. Open the note in Obsidian so that it gets indexed, or exclude it from the publication. The lists refresh by themselves once it is indexed.`
        )
        expect(starterKitText(busy, CHANGE, true)?.text).toBe(
            `Obsidian has still not indexed the note "Garden/Seed trays.md" after ${String(LONG_WAIT_MINUTES)} minutes, so the note types are not ready. ${STOPPED} Open the note in Obsidian so that it gets indexed, or exclude it from the publication, then try again.`
        )
        expect(starterKitText(unnamed, CHECK, true)?.text).toBe(
            `Obsidian has still not indexed all the notes after ${String(LONG_WAIT_MINUTES)} minutes, so the note types are not ready. Restart Obsidian if this stays. The lists refresh by themselves once it is indexed.`
        )
    })

    test('says that the plugin is not enabled, or too old, with what to do', async () => {
        const missing = await failureOf(new StarterKitProblem('not enabled', 'not enabled'))
        const old = await failureOf(new StarterKitProblem('too old', 'no recognizeNoteTypes'))

        expect(starterKitText(missing, CHECK)?.text).toBe(
            'The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types. Enable the plugin, then click Refresh.'
        )
        expect(starterKitText(missing, CHANGE)?.text).toBe(
            `The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types. ${STOPPED} Enable the plugin, then click Refresh.`
        )
        expect(starterKitText(old, CHANGE)?.text).toBe(
            `The Obsidian Starter Kit plugin is too old to give the note types. ${STOPPED} Update the plugin, then click Refresh.`
        )
        expect(starterKitText(old, CHANGE)?.busy).toBe(false)
    })

    test('gives no technical text in the message of another error', async () => {
        const error = await failureOf(
            new StarterKitProblem('failed', 'the plugin gave an error: not a note: "C.txt"')
        )

        const message = starterKitText(error, CHANGE)

        expect(message?.text).toBe(
            `The Obsidian Starter Kit could not give the note types. ${STOPPED} Click Refresh to try again. If it fails again, the console of Obsidian shows the details.`
        )
        expect(message?.text).not.toContain('C.txt')
        expect(message?.technical).toContain('not a note: "C.txt"')
    })

    test('says so when the answer of the Starter Kit cannot be read', async () => {
        const error = await noteTypesOf(
            { recognize: () => Promise.resolve({ noteTypes: 'none' }) },
            ['A.md']
        ).catch((caught: unknown) => caught)

        expect(starterKitText(error, CHECK)?.text).toBe(
            'The Obsidian Starter Kit gave note types that Vault Publish cannot read. Update both plugins, then click Refresh. If it fails again, the console of Obsidian shows the details.'
        )
    })

    test('gives the plain message of another error of the note types, from any port', async () => {
        const error = await failureOf(new Error('the file of answers cannot be read'))

        expect(starterKitText(error, CHECK)?.text).toContain(
            'The Obsidian Starter Kit could not give the note types.'
        )
    })

    test('leaves every other error as it is', () => {
        expect(starterKitText(new Error('check the vault first'), CHECK)).toBeUndefined()
        expect(starterKitText('it failed', CHANGE)).toBeUndefined()
    })
})

describe('the dates and times that the plugin shows (issue 259)', () => {
    // A local moment, so that the result never depends on the time zone of the machine.
    const moment = new Date(2031, 3, 1, 15, 5, 42)
    const canonical = `${moment.toISOString().slice(0, 19)}Z`

    test('a moment is YYYY-MM-DD HH:mm, local, on a 24-hour clock', () => {
        expect(shownTime(moment)).toBe('2031-04-01 15:05')
        expect(shownTime(new Date(2031, 11, 9, 0, 7))).toBe('2031-12-09 00:07')
    })

    test('the clock alone is HH:mm on a 24-hour clock', () => {
        expect(shownTime(moment, 'clock')).toBe('15:05')
        expect(shownTime(new Date(2031, 0, 1, 9, 0), 'clock')).toBe('09:00')
    })

    test('a time in the canonical form shows as the local moment', () => {
        expect(shownTime(canonical)).toBe('2031-04-01 15:05')
    })

    test('a text that is not a canonical time shows as it is', () => {
        expect(shownTime('10:00')).toBe('10:00')
        expect(shownTime('2031-13-45T99:00:00Z')).toBe('2031-13-45T99:00:00Z')
        expect(shownTime('10:00', 'clock')).toBe('10:00')
        expect(shownTime('yesterday', 'clock')).toBe('yesterday')
    })

    test('a date that is not valid shows as an unknown time', () => {
        expect(shownTime(new Date(Number.NaN))).toBe('an unknown time')
        expect(shownTime(new Date('not a date'), 'clock')).toBe('an unknown time')
    })
})

describe('the notice that links to the report (issue 265)', () => {
    test('it holds the text, a space and the link; the click opens the report and never follows the link', () => {
        const window = new Window()
        const doc = window.document as unknown as Document
        let opened = 0
        const fragment = noticeWithLink(
            doc,
            'Vault Publish: done. 1 note was not published.',
            'See the report in the Log tab.',
            () => {
                opened += 1
            }
        )
        const holder = doc.createElement('div')
        holder.append(fragment)
        expect(holder.textContent).toBe(
            'Vault Publish: done. 1 note was not published. See the report in the Log tab.'
        )
        const link = holder.querySelector('a')
        expect(link?.textContent).toBe('See the report in the Log tab.')
        const click = new window.MouseEvent('click', { cancelable: true, bubbles: true })
        link?.dispatchEvent(click as unknown as Event)
        expect(opened).toBe(1)
        expect(click.defaultPrevented).toBe(true)
    })
})
