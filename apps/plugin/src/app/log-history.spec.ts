import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import type { Mock } from 'bun:test'
import type { DeployReport } from '../publishing/deploy.ts'
import type { Report } from './center.ts'
import {
    DEFAULT_KEPT_GROUPS,
    GROUP_LINES,
    HISTORY_KEY,
    keptGroupsOf,
    LogHistory
} from './log-history.ts'
import type { ActionGroup, GroupStart } from './log-history.ts'
import type { DeviceStorage } from './rename-journal.ts'

// The history of the Log tab (issue 245): one group per action that the
// author or an agent started, kept in the local storage of Obsidian on this
// device. A local storage in memory stands for Obsidian: it keeps the JSON
// text, as Obsidian does, so a reload reads what a save wrote. The paths are
// invented.

/** A local storage in memory that keeps JSON text; `full` makes a save fail as a full storage does. */
class MemoryStorage implements DeviceStorage {
    readonly values = new Map<string, string>()
    saves = 0
    /** A save of more characters than this fails. */
    full = Number.POSITIVE_INFINITY
    loadLocalStorage(key: string): unknown {
        const text = this.values.get(key)
        return text === undefined ? null : (JSON.parse(text) as unknown)
    }
    saveLocalStorage(key: string, data: unknown): void {
        const text = JSON.stringify(data)
        if (text.length > this.full) {
            throw new Error('QuotaExceededError: the quota has been exceeded')
        }
        this.saves += 1
        this.values.set(key, text)
    }
}

const REPORT: Report = {
    kind: 'publication',
    report: {
        attachmentsDeleted: [],
        attachmentsRemoved: [],
        attachmentsUploaded: [],
        failed: [],
        forcedRemoved: [],
        moved: [],
        originalsNotVerified: [],
        propertyRemoved: [],
        propertySet: [],
        published: ['Garden/Alpha.md'],
        removed: [],
        skipped: [],
        updated: [],
        warnings: []
    },
    addresses: [{ path: 'Garden/Alpha.md', url: 'https://notes.example/Garden/Alpha' }]
}

const DEPLOY: DeployReport = {
    push: 'ok',
    takedown: false,
    build: 'ok',
    deploy: 'ok',
    live: true,
    url: 'https://notes.example',
    uploaded: 2,
    deleted: 0,
    warnings: []
}

const at = (minute: number): string => `2031-05-02T08:${String(minute).padStart(2, '0')}:00Z`

function info(title = 'Publication'): GroupStart {
    return { kind: 'publication', by: 'author', title }
}

/** A new action whose time is `minute`, when its first news is no line. */
function begin(history: LogHistory, minute: number, title = 'Publication'): ActionGroup {
    return history.start(info(title), () => at(minute))
}

/** One action that ends at once with one line. */
function oneAction(history: LogHistory, minute: number, text = 'Check done'): void {
    const group = begin(history, minute, `Action ${String(minute)}`)
    group.line({ time: at(minute), text })
    group.release()
}

let warn: Mock<typeof console.warn>

beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
    warn.mockRestore()
})

describe('the history of the Log tab (issue 245)', () => {
    test('the history is there after a reload, with its reports, its deploys and its lines', () => {
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage })
        const group = begin(history, 1)
        group.line({ time: '2031-05-02T08:01:00Z', text: 'Publication started' })
        group.report(REPORT)
        group.deploy(DEPLOY)
        group.release()
        const again = new LogHistory({ storage })
        expect(again.groups).toEqual([
            {
                id: 1,
                at: '2031-05-02T08:01:00Z',
                kind: 'publication',
                by: 'author',
                title: 'Publication',
                lines: [{ time: '2031-05-02T08:01:00Z', text: 'Publication started' }],
                report: REPORT,
                deploy: DEPLOY
            }
        ])
    })

    test('an action that still runs is marked so; after a reload nothing runs', () => {
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage })
        const group = begin(history, 1)
        group.line({ time: '2031-05-02T08:01:00Z', text: 'Publication started' })
        group.deploying(true)
        expect(history.groups[0]?.running).toBe(true)
        expect(history.groups[0]?.deploying).toBe(true)
        const again = new LogHistory({ storage })
        expect(again.groups[0]?.running).toBeUndefined()
        expect(again.groups[0]?.deploying).toBeUndefined()
        // A hold more (its deploy) keeps it running until the last release.
        group.hold()
        group.release()
        expect(history.groups[0]?.running).toBe(true)
        group.release()
        expect(history.groups[0]?.running).toBeUndefined()
    })

    test('the time of a group is the time of its first line, or of the clock when its first news is no line', () => {
        const history = new LogHistory({})
        const lined = begin(history, 9)
        lined.line({ time: at(2), text: 'Check started' })
        begin(history, 9).report(REPORT)
        expect(history.groups.map((group) => group.at)).toEqual([at(2), at(9)])
    })

    test('an action that says nothing and has no report adds no group', () => {
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage })
        begin(history, 1).release()
        expect(history.groups).toEqual([])
        expect(storage.saves).toBe(0)
    })

    test('the limit counts groups, 50 by default, and the oldest go first', () => {
        const history = new LogHistory({ storage: new MemoryStorage() })
        for (let minute = 0; minute < DEFAULT_KEPT_GROUPS + 2; minute += 1) {
            oneAction(history, minute)
        }
        expect(history.groups.length).toBe(DEFAULT_KEPT_GROUPS)
        expect(history.groups[0]?.title).toBe('Action 2')
        expect(history.groups.at(-1)?.title).toBe(`Action ${String(DEFAULT_KEPT_GROUPS + 1)}`)
    })

    test('a lower limit removes the oldest groups at once, and an action that runs stays', () => {
        let limit = 5
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage, limit: () => limit })
        const running = begin(history, 0, 'Runs')
        running.line({ time: at(0), text: 'Publication started' })
        for (let minute = 1; minute < 5; minute += 1) {
            oneAction(history, minute)
        }
        limit = 2
        history.trim()
        expect(history.groups.map((group) => group.title)).toEqual(['Runs', 'Action 4'])
        expect(new LogHistory({ storage }).groups.length).toBe(2)
    })

    test('one group keeps 200 lines; the lines after the cap are counted, not kept', () => {
        const history = new LogHistory({ storage: new MemoryStorage() })
        const group = begin(history, 1)
        for (let index = 0; index < GROUP_LINES + 3; index += 1) {
            group.line({ time: at(1), text: `Line ${String(index)}` })
        }
        group.release()
        const [kept] = history.groups
        expect(kept?.lines.length).toBe(GROUP_LINES)
        expect(kept?.lines.at(-1)?.text).toBe(`Line ${String(GROUP_LINES - 1)}`)
        expect(kept?.dropped).toBe(3)
    })

    test('a group is removed, a group that runs is not; a clear keeps only what runs', () => {
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage })
        oneAction(history, 1)
        oneAction(history, 2)
        const running = begin(history, 3, 'Runs')
        running.line({ time: at(3), text: 'Deploy started' })
        const [first, , third] = history.groups
        expect(history.remove(third?.id ?? 0)).toBe(false)
        expect(history.remove(first?.id ?? 0)).toBe(true)
        expect(history.groups.map((group) => group.title)).toEqual(['Action 2', 'Runs'])
        history.clear()
        expect(history.groups.map((group) => group.title)).toEqual(['Runs'])
        running.release()
        history.clear()
        expect(history.groups).toEqual([])
        expect(new LogHistory({ storage }).groups).toEqual([])
    })

    test('each change gives new objects for the changed group only, so the view keeps the others', () => {
        const changes: number[] = []
        const history = new LogHistory({
            storage: new MemoryStorage(),
            changed: () => changes.push(1)
        })
        oneAction(history, 1)
        const [before] = history.groups
        const group = begin(history, 2)
        group.line({ time: at(2), text: 'Check started' })
        expect(history.groups[0]).toBe(before)
        expect(changes.length).toBeGreaterThan(0)
    })

    test('data that cannot be read gives an empty history, with the technical text in the console only', () => {
        for (const kept of [
            'not an object',
            { version: 99, groups: [] },
            { version: 1, groups: 'none' },
            { version: 1, groups: [{ id: 'one' }] },
            {
                version: 1,
                groups: [
                    {
                        id: 1,
                        at: '2031-05-02T08:01:00Z',
                        kind: 'publication',
                        by: 'author',
                        title: 'Publication',
                        lines: [],
                        report: { kind: 'publication', report: {}, addresses: [] }
                    }
                ]
            }
        ]) {
            const storage = new MemoryStorage()
            storage.values.set(HISTORY_KEY, JSON.stringify(kept))
            warn.mockClear()
            expect(new LogHistory({ storage }).groups).toEqual([])
            expect(String(warn.mock.calls[0]?.[0])).toStartWith('Vault Publish: the history')
        }
    })

    test('a storage that is full drops the oldest groups until the history fits', () => {
        const storage = new MemoryStorage()
        const history = new LogHistory({ storage })
        oneAction(history, 1, 'x'.repeat(400))
        oneAction(history, 2, 'y'.repeat(400))
        storage.full = 1400
        oneAction(history, 3, 'z'.repeat(400))
        expect(history.groups.map((group) => group.title)).toEqual(['Action 2', 'Action 3'])
        expect(new LogHistory({ storage }).groups.map((group) => group.title)).toEqual([
            'Action 2',
            'Action 3'
        ])
        expect(String(warn.mock.calls[0]?.[0])).toContain('QuotaExceededError')
    })

    test('a storage that fails for another reason than a full quota keeps every group in memory', () => {
        const storage = new MemoryStorage()
        storage.saveLocalStorage = () => {
            throw new Error('SecurityError: the operation is insecure')
        }
        const history = new LogHistory({ storage })
        for (let minute = 1; minute <= 3; minute += 1) {
            oneAction(history, minute)
        }
        expect(history.groups.map((group) => group.title)).toEqual([
            'Action 1',
            'Action 2',
            'Action 3'
        ])
        expect(String(warn.mock.calls[0]?.[0])).toContain('SecurityError')
    })

    test('a group whose first line comes after its last release does not run, and can be removed', () => {
        const history = new LogHistory({})
        const group = begin(history, 1)
        group.release()
        group.line({ time: at(2), text: 'Check done' })
        const [late] = history.groups
        expect(late?.running).toBeUndefined()
        expect(history.remove(late?.id ?? 0)).toBe(true)
    })

    test('the last release of a group trims too: the history never stays over the limit', () => {
        const history = new LogHistory({ limit: () => 2 })
        const running = [1, 2, 3, 4].map((minute) => {
            const group = begin(history, minute, `Runs ${String(minute)}`)
            group.line({ time: at(minute), text: 'Check started' })
            return group
        })
        expect(history.groups.length).toBe(4)
        for (const group of running) {
            group.release()
        }
        expect(history.groups.map((group) => group.title)).toEqual(['Runs 3', 'Runs 4'])
    })

    test('every group that a trim removes is told, after the change', () => {
        let limit = 3
        const removed: string[] = []
        const history = new LogHistory({
            limit: () => limit,
            removed: (groups) => {
                removed.push(...groups.map((group) => group.title))
            }
        })
        for (let minute = 1; minute <= 4; minute += 1) {
            oneAction(history, minute)
        }
        expect(removed).toEqual(['Action 1'])
        limit = 1
        history.trim()
        expect(removed).toEqual(['Action 1', 'Action 2', 'Action 3'])
    })

    test('with no storage, the history lives in memory', () => {
        const history = new LogHistory({})
        oneAction(history, 1)
        expect(history.groups.length).toBe(1)
    })
})

describe('the setting "Actions kept in the log" (issue 245)', () => {
    test('empty or not a whole number gives 50; a number from 1 to 500 is kept; more gives 500', () => {
        expect(keptGroupsOf('')).toBe(50)
        expect(keptGroupsOf('  ')).toBe(50)
        expect(keptGroupsOf('soon')).toBe(50)
        expect(keptGroupsOf('2.5')).toBe(50)
        expect(keptGroupsOf('0')).toBe(50)
        expect(keptGroupsOf('-3')).toBe(50)
        expect(keptGroupsOf(' 1 ')).toBe(1)
        expect(keptGroupsOf('120')).toBe(120)
        expect(keptGroupsOf('500')).toBe(500)
        expect(keptGroupsOf('9000')).toBe(500)
    })
})
