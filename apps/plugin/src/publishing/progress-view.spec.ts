import { describe, expect, test } from 'bun:test'
import { foldProgress } from '@dsebastien-website/deploy-progress'
import type { ProgressEvent } from '@dsebastien-website/deploy-progress'
import {
    BLOCKED,
    everyMessage,
    onlineNotice,
    progressStatusText,
    rowsDone,
    rowsOfPlan,
    rowsSaved,
    statusText,
    stepLine
} from './progress-view.ts'
import type { ProgressView, RunStep } from './progress-view.ts'

// The texts of the progress (issue 231, rule 23): plain words, no internal term.

const at = (seconds: number): string => new Date(Date.UTC(2031, 3, 1, 8, 0, seconds)).toISOString()

function building(): ProgressView {
    const events: ProgressEvent[] = [
        { kind: 'begin', at: at(0), takedown: false },
        { kind: 'start', step: 'build', at: at(0) },
        { kind: 'count', step: 'build', at: at(5), done: 8400, total: 20777 }
    ]
    return { state: foldProgress(events), leftMs: 5 * 60_000 + 1, stopRequested: false }
}

describe('the texts of the progress', () => {
    test('the status bar says the step, its count and the time left', () => {
        expect(statusText(building())).toBe(
            'Publishing: building 8,400 of 20,777 pages, 6 min left'
        )
    })

    test('the panel says the same with a capital', () => {
        expect(stepLine(building())).toBe('Building 8,400 of 20,777 pages, 6 min left')
    })

    test('with no time left known, only the step', () => {
        const { leftMs: _left, ...view } = building()
        expect(stepLine(view)).toBe('Building 8,400 of 20,777 pages')
    })

    test('before the first step the deploy is getting ready', () => {
        const state = foldProgress([{ kind: 'begin', at: at(0), takedown: false }])
        expect(stepLine({ state, stopRequested: false })).toBe('Getting ready')
    })

    test('the notice at the end names the address of the site', () => {
        expect(onlineNotice('https://notes.example.org/')).toBe(
            'The site is online: https://notes.example.org/'
        )
    })
})

describe('the status bar follows the step of a run (issue 232)', () => {
    test('each step of a run has its own line, and the deploy goes first while it runs', () => {
        const at = (step: RunStep | undefined, deploying = false, blocked = false) =>
            progressStatusText({ deploying, view: building(), step, blocked })
        expect(at('preparing')).toBe('Publishing: preparing the notes')
        expect(at('writing')).toBe('Publishing: saving the notes')
        expect(at('pushing')).toBe('Publishing: sending the notes')
        expect(at('correcting')).toBe('Publishing: updating the state of the notes')
        expect(at('checking')).toBe('Looking for changes in the notes')
        expect(at('correcting', true)).toBe(
            'Publishing: building 8,400 of 20,777 pages, 6 min left'
        )
    })

    test('with no step and no deploy, the line goes, but the line of what blocked', () => {
        const at = (blocked: boolean) =>
            progressStatusText({ deploying: false, view: undefined, step: undefined, blocked })
        expect(at(false)).toBeUndefined()
        expect(at(true)).toBe(BLOCKED)
    })
})

describe('the rows of a publication', () => {
    const plan = {
        publish: ['a.md'],
        update: ['b.md'],
        remove: ['c.md'],
        forcedRemove: ['d.md']
    }

    test('every note of the plan waits, then is saved, then turns online, updated or removed together', () => {
        const rows = rowsOfPlan(plan)
        expect(rows.map((row) => [row.path, row.state])).toEqual([
            ['a.md', 'waiting'],
            ['b.md', 'waiting'],
            ['c.md', 'waiting'],
            ['d.md', 'waiting']
        ])
        expect(rowsSaved(rows).every((row) => row.state === 'saved')).toBe(true)
        expect(rowsDone(rowsSaved(rows)).map((row) => row.state)).toEqual([
            'online',
            'updated',
            'removed',
            'removed'
        ])
    })
})

describe('rule 23: no internal term in what the center shows of the progress', () => {
    test('every message of the progress is plain', () => {
        const internal =
            /deploy|marker|commit|push|content store|worker|wrangler|process|stdout|manifest|seal|--|\b[0-9a-f]{7,}\b|\.jsonl?|\bpid\b|R2\b|git/iu
        const messages = everyMessage()
        expect(messages.length).toBeGreaterThan(20)
        for (const message of messages) {
            expect(message).not.toMatch(internal)
        }
    })
})
