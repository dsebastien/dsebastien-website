import { describe, expect, test } from 'bun:test'
import { isolateName, isolateNames, lockState, waysOut } from './messages.ts'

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
