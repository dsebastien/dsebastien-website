import { describe, expect, spyOn, test } from 'bun:test'
import { appendFile, mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import {
    bulkScope,
    bulkText,
    filterRows,
    NO_CHOICES,
    rowsOf,
    setTicks,
    SKIP_REASONS,
    summaryOf,
    toggleRow,
    markUnpublish
} from '../publishing/center.ts'
import type { Row } from '../publishing/center.ts'
import {
    deployCommandOf,
    reportOfNothing,
    reportOfStartError,
    reportOfRun
} from '../publishing/deploy.ts'
import { PublicationCenter } from './center.ts'
import {
    CHANGES_NOT_SHOWN,
    DEPLOY_FAILED,
    deployNotSetText,
    deploySentence,
    nextRun,
    noticeOf,
    problemsText,
    REPORT_LINK,
    runLineText
} from './center.ts'
import type { DeploymentState, LastRun } from './center.ts'
import type { DeployReport } from '../publishing/deploy.ts'
import type { Destination } from './destination.ts'
import type { Vault } from '../publishing/ports.ts'
import {
    NOTE,
    SECOND,
    PLAN,
    git,
    statOf,
    setUp,
    JOURNAL,
    renameNote,
    replaceNote,
    goneText,
    sameBytes,
    setUpWithEditsAfterPreparation,
    fakeDeploy,
    deployEnd,
    live,
    quietCheckDone
} from './center-test-setup.ts'
import type { DeviceStorage } from './rename-journal.ts'

// The controller of the publication center (issue 39, R67): the click on Publish: what it writes,
// the edits and the events of Obsidian around it, the guards of the click. It runs the operations
// of the logic on a device with the content store in memory (`makeMemoryStores()`, issue 247): a
// copy of the fixture vault, a copy of the content store and an attachment storage made for the
// test. The set-up is in `center-test-setup.ts`.

describe('the line of the last run (issue 265)', () => {
    test('a publication leaves one line with its counts until the next check, and the report stays', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))

        await center.publish()

        expect(center.state.lastRun?.line).toBe(true)
        expect(center.state.lastRun?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
        expect(runLineText(center.state)).toBe('Published 2 notes.')
        expect(REPORT_LINK).toBe('See the report in the Log tab.')
        const report = center.state.report
        await center.check()
        expect(center.state.lastRun?.line).toBe(false)
        expect(center.state.report).toBe(report)
        expect(center.state.lastRun?.at).toBeDefined()
    }, 60_000)

    test('while a new run goes, the report before is marked as the run before, until its own report comes (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        expect(center.state.lastRun?.older).toBe(false)
        const first = center.state.report
        const seen: (boolean | undefined)[] = []
        const during: { text: string; link: boolean }[] = []
        center.subscribe(() => {
            if (center.state.activity === 'publishing' && center.state.report === first) {
                seen.push(center.state.lastRun?.older)
                if (during.length === 0) {
                    during.push(noticeOf(center.state, 'Vault Publish: failed'))
                }
            }
        })
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        await center.publish()

        expect(seen).toContain(true)
        expect(seen).not.toContain(false)
        // The notice of a run that has no report of its own names no old counts and links to no old report.
        expect(during).toEqual([{ text: 'Vault Publish: failed', link: false }])
        expect(center.state.report).not.toBe(first)
        expect(center.state.lastRun?.older).toBe(false)
        expect(noticeOf(center.state, 'Vault Publish: done')).toEqual({
            text: 'Vault Publish: done',
            link: true
        })
    }, 60_000)

    const empty = {
        attachmentsDeleted: [],
        attachmentsRemoved: [],
        attachmentsUploaded: [],
        failed: [],
        forcedRemoved: [],
        moved: [],
        originalsNotVerified: [],
        propertyRemoved: [],
        propertySet: [],
        published: [],
        removed: [],
        skipped: [],
        updated: [],
        warnings: []
    }

    test('the notice of a run says the notes not published and failed of its own report, with the link', () => {
        const report = {
            kind: 'publication',
            report: {
                ...empty,
                published: ['Garden/A.md'],
                failed: [{ path: 'Garden/B.md', reason: 'r' }]
            },
            addresses: [],
            leftOut: ['Garden/X.md']
        } as const
        const fresh = { at: '2026-12-17T10:00:00Z', line: true, older: false, deploys: false }
        expect(noticeOf({ report, lastRun: fresh }, 'Vault Publish: done')).toEqual({
            text: 'Vault Publish: done 1 note was not published. 1 note failed.',
            link: true
        })
        // Read, or the run before: no link and no count.
        for (const lastRun of [{ ...fresh, line: false }, { ...fresh, older: true }, undefined]) {
            expect(noticeOf({ report, lastRun }, 'Vault Publish: failed')).toEqual({
                text: 'Vault Publish: failed',
                link: false
            })
        }
    })

    test('closing the report takes its line and its time with it', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        center.closeReport()

        expect(center.state.report).toBeUndefined()
        expect(center.state.lastRun).toBeUndefined()
    }, 60_000)
})

/** A local storage in memory that keeps JSON text, as Obsidian does: a reload reads what a save wrote. */
function memoryLocalStorage(): DeviceStorage {
    const values = new Map<string, string>()
    return {
        loadLocalStorage: (key) => {
            const text = values.get(key)
            return text === undefined ? null : (JSON.parse(text) as unknown)
        },
        saveLocalStorage: (key, data) => {
            values.set(key, JSON.stringify(data))
        }
    }
}

/** Waits until no action of the history runs: its deploy and its refresh of the lists ended too. */
async function historyEnd(center: PublicationCenter): Promise<void> {
    while (center.state.history.some((group) => group.running === true)) {
        await Bun.sleep(5)
    }
}

const titlesOf = (center: PublicationCenter): string[] =>
    center.state.history.map((group) => `${group.by} ${group.kind}: ${group.title}`)

describe('the history of the Log tab (issue 245)', () => {
    test('a publication is one group with its report, its deploy and its lines, and it is there after a reload of the plugin', async () => {
        await using stores = await makeMemoryStores()
        const storage = memoryLocalStorage()
        const fake = fakeDeploy(live)
        const { center, device } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            history: { storage }
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)
        await historyEnd(center)

        expect(titlesOf(center)).toEqual(['author check: Check', 'author publication: Publication'])
        const [check, publication] = center.state.history
        expect(check?.lines.map((line) => line.text).at(-1)).toStartWith('Check done')
        expect(publication?.report).toEqual(center.state.report)
        expect(publication?.deploy?.live).toBe(true)
        const texts = publication?.lines.map((line) => line.text) ?? []
        expect(texts).toContain('Deploy started')
        expect(texts).toContain('Deploy done: live at https://preview.example.org/')
        expect(publication?.running).toBeUndefined()

        // A reload of the plugin: a new controller on the same local storage.
        const again = new PublicationCenter({
            device,
            pull: () => Promise.resolve(),
            now: () => new Date(Date.UTC(2031, 3, 2)),
            deviceName: 'garden-shed',
            history: { storage }
        })
        expect(again.state.history).toEqual(center.state.history)
        expect(again.state.history[1]?.report).toEqual(center.state.report)
    }, 60_000)

    test('an action inside another adds no group, and an automatic action adds none', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)
        // The check that opening the center starts, as the plugin asks it.
        await center.check(false, true)
        expect(center.state.history).toEqual([])
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        // The check before the publication, its deploy and the quiet check after the deploy.
        await center.publish()
        await deployEnd(center)
        await quietCheckDone(center)
        await historyEnd(center)

        expect(titlesOf(center)).toEqual(['author publication: Publication'])
        // A deploy that the plugin starts by itself (a takedown that waits) adds none.
        await center.deploy(false, true)
        await historyEnd(center)
        expect(titlesOf(center)).toEqual(['author publication: Publication'])
        // A deploy that the author asks for is a group of its own.
        await center.deploy()
        await historyEnd(center)
        expect(titlesOf(center)).toEqual([
            'author publication: Publication',
            'author deploy: Deploy of the site'
        ])
        expect(center.state.history[1]?.deploy?.push).toBe('skipped')
    }, 60_000)

    test('an action of an agent says so in its title; a refused action gets a group with its reason', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.serve({ tool: 'unlock' })
        const checking = center.check()
        await center.unlock()
        await checking

        expect(titlesOf(center)).toEqual([
            'agent other: Removal of the lock, started by an agent',
            'author check: Check',
            'author other: Removal of the lock'
        ])
        expect(center.state.history[2]?.lines.map((line) => line.text)).toEqual([
            'Unlock refused: a check runs already'
        ])
    }, 60_000)

    test('a read of an agent is no action: it adds no group', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check(false, true)
        await center.serve({ tool: 'status' })
        await center.serve({ tool: 'guards' })
        await center.serve({ tool: 'plan', include: [], hold: [], remove: [], pair: [] })
        await center.serve({ tool: 'deploy', last: true })
        await historyEnd(center)

        expect(center.state.history).toEqual([])
    }, 60_000)

    test('a review that the author cancels gets a group that says that nothing changed', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check(false, true)
        const review = await center.reviewSetting({ action: 'noindex', path: '10 Garden' })
        if (review === undefined) throw new Error(center.state.error)
        expect(center.state.history).toEqual([])

        center.reviewCancelled(review)

        expect(titlesOf(center)).toEqual(['author setting: Change of a setting'])
        expect(center.state.history[0]?.lines.map((line) => line.text)).toEqual([
            'Cancelled by the author: nothing changed'
        ])
        expect(center.state.history[0]?.running).toBeUndefined()
    }, 60_000)

    test('a limit that removes the group of the last run takes the line of Publish with it', async () => {
        await using stores = await makeMemoryStores()
        let limit = 5
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            history: { limit: () => limit }
        })
        await center.check(false, true)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await historyEnd(center)
        expect(center.state.lastRun?.line).toBe(true)

        // A new group over the limit of 1 removes it.
        limit = 1
        await center.unlock()

        expect(titlesOf(center)).toEqual(['author other: Removal of the lock'])
        expect(center.state.report).toBeUndefined()
        expect(center.state.lastRun).toBeUndefined()
    }, 60_000)

    test('the group of an action that runs cannot be removed nor cleared; then it can', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const publication = center.state.history[1]
        expect(publication?.running).toBe(true)
        expect(publication?.deploying).toBe(true)

        expect(center.removeLogGroup(publication?.id ?? 0)).toBe(false)
        center.clearLog()
        expect(titlesOf(center)).toEqual(['author publication: Publication'])

        fake.release()
        await deployEnd(center)
        await historyEnd(center)
        expect(center.state.history[0]?.deploying).toBeUndefined()
        expect(center.removeLogGroup(publication?.id ?? 0)).toBe(true)
        expect(center.state.history).toEqual([])
    }, 60_000)

    test('the removal of the group of the last run takes its line in Publish, as the close of its report did', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await historyEnd(center)
        expect(center.state.lastRun?.line).toBe(true)
        const [check, publication] = center.state.history

        expect(center.removeLogGroup(check?.id ?? 0)).toBe(true)
        expect(center.state.lastRun?.line).toBe(true)
        center.clearLog()

        expect(publication?.report).toBeDefined()
        expect(center.state.history).toEqual([])
        expect(center.state.report).toBeUndefined()
        expect(center.state.lastRun).toBeUndefined()
    }, 60_000)

    test('a lower limit removes the oldest groups at once', async () => {
        await using stores = await makeMemoryStores()
        let limit = 3
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            history: { storage: memoryLocalStorage(), limit: () => limit }
        })
        await center.check()
        await center.fullCheck()
        await center.check()
        expect(titlesOf(center)).toEqual([
            'author check: Check',
            'author check: Full check',
            'author check: Check'
        ])
        limit = 1
        center.logLimitChanged()
        expect(titlesOf(center)).toEqual(['author check: Check'])
    }, 60_000)
})

describe('the words of the line of a run (issue 265)', () => {
    const none = {
        attachmentsDeleted: [],
        attachmentsRemoved: [],
        attachmentsUploaded: [],
        failed: [],
        forcedRemoved: [],
        moved: [],
        originalsNotVerified: [],
        propertyRemoved: [],
        propertySet: [],
        published: [],
        removed: [],
        skipped: [],
        updated: [],
        warnings: []
    }

    test('names each count that is not zero, in plain words', () => {
        const published = Array.from({ length: 12 }, (_, index) => `Garden/N${String(index)}.md`)
        expect(
            runLineText({
                report: {
                    kind: 'publication',
                    report: {
                        ...none,
                        published,
                        updated: ['Garden/A.md', 'Garden/B.md', 'Garden/C.md'],
                        removed: ['Garden/Old.md']
                    },
                    addresses: []
                }
            })
        ).toBe('Published 12 notes, updated 3, removed 1.')
        expect(
            runLineText({
                report: {
                    kind: 'publication',
                    report: { ...none, updated: ['Garden/A.md'] },
                    addresses: []
                }
            })
        ).toBe('Updated 1 note.')
        expect(
            runLineText({
                report: { kind: 'publication', report: none, addresses: [] }
            })
        ).toBe('Nothing changed.')
    })

    test('says so when notes were left out, with their count', () => {
        const line = (leftOut: string[]): string | undefined =>
            runLineText({
                report: {
                    kind: 'publication',
                    report: { ...none, published: ['Garden/A.md'] },
                    addresses: [],
                    leftOut
                }
            })
        expect(line(['Garden/X.md'])).toBe('Published 1 note. 1 note was not published.')
        expect(line(['Garden/X.md', 'Garden/Y.md'])).toBe(
            'Published 1 note. 2 notes were not published.'
        )
        expect(line([])).toBe('Published 1 note.')
    })

    test('a run with only left-out notes does not say that nothing changed, and a failure has its own sentence', () => {
        const only = runLineText({
            report: {
                kind: 'publication',
                report: none,
                addresses: [],
                leftOut: ['Garden/X.md', 'Garden/Y.md']
            }
        })
        expect(only).toBe('2 notes were not published.')
        const failed = runLineText({
            report: {
                kind: 'publication',
                report: {
                    ...none,
                    published: ['Garden/A.md'],
                    failed: [{ path: 'Garden/B.md', reason: 'a reason' }]
                },
                addresses: []
            }
        })
        expect(failed).toBe('Published 1 note. 1 note failed.')
        expect(problemsText(undefined)).toBeUndefined()
        expect(
            problemsText({
                kind: 'publication',
                report: { ...none, failed: [{ path: 'Garden/B.md', reason: 'r' }] },
                addresses: [],
                leftOut: ['Garden/X.md']
            })
        ).toBe('1 note was not published. 1 note failed.')
    })

    describe('the result of the deploy of the same run (issue 265)', () => {
        const base: DeployReport = {
            push: 'ok',
            takedown: false,
            build: 'ok',
            deploy: 'ok',
            live: true,
            url: 'https://notes.example',
            uploaded: 3,
            deleted: 0,
            warnings: []
        }
        const done = (report: Partial<DeployReport>): DeploymentState => ({
            running: false,
            report: { ...base, ...report },
            output: ''
        })
        const run = {
            report: {
                kind: 'publication',
                report: { ...none, published: ['Garden/A.md', 'Garden/B.md', 'Garden/C.md'] },
                addresses: []
            }
        } as const

        test('live: the line gives the address', () => {
            expect(runLineText({ ...run, deployment: done({}) })).toBe(
                'Published 3 notes. The site is live (https://notes.example).'
            )
        })

        test('a deploy that runs says that the site is not updated yet', () => {
            expect(runLineText({ ...run, deployment: { running: true } })).toBe(
                'Published 3 notes. The deploy runs: the site is not updated yet.'
            )
        })

        test('failed: the line keeps the plain text and what to do next, never the error', () => {
            const line = runLineText({
                ...run,
                deployment: done({ deploy: 'failed', live: false, error: 'exit code 1: boom' })
            })
            expect(line).toBe(`Published 3 notes. ${DEPLOY_FAILED}`)
            expect(line).not.toContain('boom')
        })

        test('done but not live yet, and stopped by the author, say so', () => {
            expect(runLineText({ ...run, deployment: done({ live: false }) })).toBe(
                'Published 3 notes. The deploy is done, but the site does not show the new version yet.'
            )
            expect(
                runLineText({
                    ...run,
                    deployment: done({
                        deploy: 'failed',
                        live: false,
                        error: 'the deploy was stopped by the author, with the programs that it started'
                    })
                })
            ).toContain('stopped')
        })

        test('a device with no deployment says what to set', () => {
            const line = runLineText({
                ...run,
                deployment: done({
                    build: 'skipped',
                    deploy: 'skipped',
                    live: false,
                    error: 'nothing was deployed: the folder of the site code is not set (x)'
                })
            })
            expect(line).toContain('No deployment is set on this device')
        })

        test('pages that stay offline are counted, with the live address', () => {
            const warning =
                'The page of "Garden/Z.md" is offline: its properties cannot be read. Fix the note, then publish it again.'
            const line = runLineText({
                ...run,
                deployment: done({ warnings: [warning, 'a technical one'] })
            })
            expect(line).toBe(
                'Published 3 notes. The site is live (https://notes.example). 1 note stays offline: their properties cannot be read. See the report.'
            )
            expect(deploySentence(undefined)).toBeUndefined()
        })
    })

    test('the last run follows its marks in one place', () => {
        const at = '2026-12-17T10:00:00Z'
        const fresh = nextRun(undefined, 'new', () => at) as LastRun
        expect(fresh).toEqual({ at, line: true, older: false, deploys: false })
        expect(nextRun(fresh, 'older', () => 'x')).toEqual({
            at,
            line: true,
            older: true,
            deploys: false
        })
        expect(nextRun(fresh, 'read', () => 'x')).toEqual({
            at,
            line: false,
            older: false,
            deploys: false
        })
        expect(nextRun(fresh, 'cleared', () => 'x')).toBeUndefined()
        expect(nextRun(undefined, 'older', () => 'x')).toBeUndefined()
        expect(nextRun(fresh, 'deployed', () => 'x')?.deploys).toBe(true)
        expect(
            nextRun(
                nextRun(fresh, 'older', () => 'x'),
                'deployed',
                () => 'x'
            )?.deploys
        ).toBe(false)
        expect(nextRun(undefined, 'new', () => at, true)?.deploys).toBe(true)
    })

    test('a takedown and a deploy with no publication have their own words', () => {
        expect(
            runLineText({
                report: {
                    kind: 'takedown',
                    report: {
                        takenDown: ['Garden/A.md', 'Garden/B.md'],
                        warnings: []
                    } as never,
                    addresses: []
                }
            })
        ).toBe('Removed 2 notes from the site.')
        expect(runLineText({})).toBeUndefined()
        expect(runLineText({ deployment: { running: true } })).toBeUndefined()
    })
})

describe('the publication center', () => {
    test('publishes the ticked notes, reports them with their addresses, and checks again', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        expect(center.label()).toBe('Publish: 2 new')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind).toBe('publication')
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND,
            NOTE
        ])
        expect(state.report?.addresses).toEqual([
            {
                path: SECOND,
                url: 'https://notes.dsebastien.net/10+Garden/Compost+basics'
            },
            {
                path: NOTE,
                url: 'https://notes.dsebastien.net/10+Garden/Frost+dates+explained'
            }
        ])
        expect(state.queue?.unchanged).toEqual([SECOND, NOTE])
        expect(state.choices).toEqual(NO_CHOICES)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('publishes the ticked notes when the vault changed after the check, and leaves the rest for the next publication (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 new')
        // The published note is edited after the check: the author never
        // saw it in the lists, so it waits.
        await writeFile(join(vault, NOTE), 'An edit after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.report.updated : []).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.skipped : []).toEqual([
            { reason: SKIP_REASONS.changedAfterCheck, paths: [NOTE] }
        ])
        expect(SKIP_REASONS.changedAfterCheck).not.toMatch(/\b(plan|check|source|selection)\b/u)
        expect(started.at(-1)).toBe('Publish: 1 new')
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).not.toContain('An edit after')
        // No check after the run (issue 232, S4): the note keeps its mark until the next check.
        expect(center.stateOf(NOTE).label).toContain('(edited since the check)')
        await center.check()
        expect(center.state.queue?.changed).toEqual([NOTE])
    }, 60_000)

    test('a ticked note that is gone from the vault is not published, and the message names it in plain words (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        // The note goes away after the check.
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.report).toBeUndefined()
        expect(state.error).toBe(
            `"${NOTE}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
        )
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(state.queue?.new).not.toContain(NOTE)
    }, 60_000)

    test('a ticked note that is gone is left out, and the other ticked notes are published (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${NOTE}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('the plan of the view reads the open users of guardedAttachments after the plan: an update that drops the open file', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await sameBytes(vault, center, true)
        // The update of the other note no longer lists the same bytes.
        const text = await readFile(join(vault, SECOND), 'utf8')
        await writeFile(join(vault, SECOND), text.replace('\n[[two.txt]]\n', ''))
        await center.check()

        expect(center.plan()?.guardedAttachments).toEqual([NOTE])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('the plan of the view reads the open users of guardedAttachments after the plan: a new note that publishes the same bytes', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await sameBytes(vault, center, false)
        await center.check()
        expect(center.plan()?.guardedAttachments).toEqual([NOTE])
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        expect(center.plan()?.guardedAttachments).toEqual([])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([SECOND])
    }, 60_000)

    test('publishes a ticked changed note edited after the check with its new text, and names no skip (R140, issue 224)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        expect(center.label()).toBe('Publish: 1 update')
        await appendFile(join(vault, NOTE), 'A paragraph written after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report : undefined
        expect(report?.report.updated).toEqual([NOTE])
        expect(report?.skipped).toEqual([])
        expect(report?.leftOut).toEqual([])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A paragraph written after the check.'
        )
    }, 60_000)

    test('lists a note that is older than the published version apart, unticked, and publishes a ticked one edited after the check with its new text (R108, issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const first = await readFile(join(vault, NOTE), 'utf8')
        await writeFile(join(vault, NOTE), `${first}A second paragraph.\n`)
        await center.check()
        await center.publish()
        // A device that lags behind still has the first text.
        await writeFile(join(vault, NOTE), first)
        await center.check()
        expect(center.state.queue?.olderThanPublished).toEqual([NOTE])
        expect(center.label()).toBe('Nothing to publish')
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        expect(center.label()).toBe('Publish: 1 update')
        await writeFile(join(vault, NOTE), `${first}A third paragraph.\n`)
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.updated : []
        ).toEqual([NOTE])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain('A third paragraph.')
    }, 60_000)

    test('keeps the choices that the author made while a publication ran, and publishes them next by itself (issue 224)', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const publishing = center.publish()
        center.choose((queue, choices) => markUnpublish(queue, choices, SECOND))
        await publishing

        // The click published what it held; the mark of the run went out next.
        expect(started).toEqual(['Publish: 1 new', 'Publish: 1 new', 'Publish: 1 removal'])
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('a ticked new note that another note replaced is published as it is at the click (decision of the author, issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // Another note at the same path, made after the check.
        await replaceNote(vault, center, NOTE, 'Another note at the same path\n')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'Another note at the same path'
        )
    }, 60_000)

    test('a ticked published note deleted after the check is left out with one plain line, and stays on the site (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 new, 1 update')
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.published).toEqual([SECOND])
        expect(report?.removed).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            goneText(NOTE)
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
    }, 60_000)

    test('publishes a ticked new note edited after the check with its new text, with no message (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // The author, or a plugin that writes a property, edits the note.
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A line written after the check.'
        )
    }, 60_000)

    test('a note edited between the preparation and the write is published with its text at the click, and the next check lists it changed (issue 232)', async () => {
        await using stores = await makeMemoryStores()
        const edits = { left: 0 }
        const { copy, center, started } = await setUpWithEditsAfterPreparation(stores, edits)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        edits.left = 1

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        // No scan again before the write (issue 232, item 4b): the text of the click goes.
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).not.toContain(
            'Written after the preparation.'
        )
        // The edit came with no event: the next check finds it (issue 232, S4).
        await center.check()
        expect(center.state.queue?.changed).toContain(NOTE)
    }, 60_000)

    test('a ticked new note whose address is the address of another note is left out with what to do, and the others are published (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        // A folder that differs from a note only in letter case: one URL.
        const rows = '10 Garden/garden plan/Rows.md'
        await mkdir(join(vault, '10 Garden', 'garden plan'), { recursive: true })
        await writeFile(join(vault, rows), '# Rows\n')
        await center.check()
        center.choose((queue, choices) =>
            toggleRow(queue, toggleRow(queue, toggleRow(queue, choices, PLAN), rows), SECOND)
        )

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND,
            PLAN
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            '"10 Garden/Garden plan" and "10 Garden/garden plan" cannot both be published: they differ only in letter case or in Unicode form, and the site gives them one URL.'
        ])
    }, 60_000)

    test('publishes a ticked new note edited after the check whose event never comes, with its new text (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A line written after the check.'
        )
    }, 60_000)

    test('a ticked new note that a guard refuses after its edit is left out with one plain line, and the others are published (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        const file = join(vault, NOTE)
        await writeFile(
            file,
            (await readFile(file, 'utf8')).replace('ai_generated: true', 'publish_ignore: true')
        )
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${NOTE}" was not published: it now has the property publish_ignore.`
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(JSON.stringify(await readdir(copy, { recursive: true }))).not.toContain('Frost')
    }, 60_000)

    test('a ticked new note that a guard refuses after its edit is not published, alone (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        const file = join(vault, NOTE)
        await writeFile(
            file,
            (await readFile(file, 'utf8')).replace('ai_generated: true', 'publish_ignore: true')
        )

        await center.publish()

        expect(center.state.error).toBe(
            `"${NOTE}" was not published: it now has the property publish_ignore.`
        )
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
    }, 60_000)

    test('an event of a new note whose text did not change is no reason to refuse it', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // A late event of an own write of the tool, with no size and time.
        center.noteChanged(NOTE)

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('the failure of a publication stays after a check, until the author closes it or the next publication starts', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // The only ticked note is deleted before the click.
        const text = await readFile(join(vault, NOTE), 'utf8')
        await rm(join(vault, NOTE))
        await center.publish()
        const failure = center.state.error
        expect(failure).toBe(goneText(NOTE))

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(center.state.failure).toBe(failure)
        center.closeFailure()
        expect(center.state.failure).toBeUndefined()

        await writeFile(join(vault, NOTE), text)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await rm(join(vault, NOTE))
        await center.publish()
        expect(center.state.failure).toBe(failure)
        // The next publication starts with no failure.
        await writeFile(join(vault, NOTE), text)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const publishing = center.publish()
        expect(center.state.failure).toBeUndefined()
        await publishing
        expect(center.state.failure).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('says that a publication started only when its plan is the plan of the label', async () => {
        await using stores = await makeMemoryStores()
        const { center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(started).toEqual(['Publish: 1 new'])
    }, 60_000)

    test('the corrections of the property after a publication are no edits, however many events they give', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        // Obsidian reports the write of the property after the check, two times.
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        expect(center.stateOf(NOTE).label).toBe('Live')
        // An edit of the author, of the same size: its time is another one.
        const file = join(vault, NOTE)
        const text = await Bun.file(file).text()
        await writeFile(file, text.replace('frost', 'Frost'))
        const later = new Date(Date.now() + 5_000)
        await utimes(file, later, later)
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        expect(center.stateOf(NOTE).label).toBe('Live (edited since the check)')
    }, 60_000)

    // Obsidian reports the write of `app.vault.process` before the write
    // returns: the event comes before the run records the write (review of
    // issue 106). A run of an agent keeps the marks of the new notes.
    test('an event that Obsidian reports during the write of a run is no edit', async () => {
        await using stores = await makeMemoryStores()
        const MISTAKE = '10 Garden/Carried by mistake.md'
        const ref: { center?: PublicationCenter } = {}
        const reporting = (vault: Vault, folder: string): Vault => ({
            ...vault,
            async write(path, text, before) {
                const wrote = await vault.write(path, text, before)
                ref.center?.noteChanged(path, await statOf(folder, path))
                return wrote
            },
            forRun: () => reporting(vault.forRun(), folder)
        })
        const { center, vault } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            (device, folder) => ({
                ...device,
                vault: reporting(device.vault, folder)
            })
        )
        ref.center = center
        // A new note that carries the state property by mistake: every
        // publication removes it.
        await writeFile(join(vault, MISTAKE), '---\npublic_note: true\n---\nA note\n')
        await center.check()
        const planned = JSON.parse(
            (await center.serve({ tool: 'plan', include: [NOTE], hold: [], remove: [], pair: [] }))
                .output
        ) as { id: string }

        await center.serve({ tool: 'publish', plan: planned.id })

        expect(center.state.report?.kind).toBe('publication')
        expect(center.stateOf(MISTAKE).label).toBe('Not published')
    }, 60_000)

    test('an event of a note written by a run whose size and time cannot be read is an edit', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        center.noteChanged(NOTE)

        expect(center.stateOf(NOTE).label).toBe('Live (edited since the check)')
    }, 60_000)
})

describe('the findings of the first real pass in the publication center (issue 154)', () => {
    test('select shown and unselect shown act on every shown row of Changed, each time, and name the rows that they leave (R132)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                rowsOf(queue, choices).new.map((row) => row.path),
                true
            )
        )
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rm(join(vault, NOTE))
        await writeFile(join(vault, moved), 'Another text at the new path.\n')
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        for (const path of [SECOND, PLAN]) {
            await appendFile(join(vault, path), '\nOne more line.\n')
        }
        await center.check()
        const changed = (): Row[] => {
            const { queue, choices } = center.state
            return queue === undefined ? [] : rowsOf(queue, choices).changed
        }
        const groups = (rows: readonly Row[], group: Row['group']): Row[] =>
            rows.filter((row) => row.group === group)
        const technical = groups(changed(), 'technical').length
        expect(technical).toBeGreaterThan(0)
        expect(groups(changed(), 'movedEdited').map((row) => row.path)).toEqual([moved])
        expect(groups(changed(), 'changed').map((row) => row.path)).toEqual([SECOND, PLAN])
        // Each use, with no filter and with a filter on, three times (R132).
        for (const filter of [
            { text: '', folder: '' },
            { text: 'garden', folder: '10 Garden' },
            // A filter that shows one technical update and hides the other ones.
            { text: groups(changed(), 'technical')[0]?.path ?? '', folder: '' }
        ]) {
            for (const round of [1, 2, 3]) {
                for (const ticked of [false, true]) {
                    const shown = filterRows(changed(), filter)
                    const shownTechnical = groups(shown, 'technical').length
                    const lineBefore = !center.state.choices.holdTechnical
                    center.choose((queue, choices) =>
                        setTicks(
                            queue,
                            choices,
                            shown.map((row) => row.path),
                            ticked
                        )
                    )
                    const after = filterRows(changed(), filter)
                    expect({ round, ticked, edited: groups(after, 'changed') }).toEqual({
                        round,
                        ticked,
                        edited: groups(after, 'changed').map((row) => ({ ...row, ticked }))
                    })
                    // The technical updates follow their one line (PUB-24):
                    // "unselect shown" unticks it when one of them is shown,
                    // "select shown" ticks it when every one of them is shown.
                    const line = ticked
                        ? shownTechnical === technical || lineBefore
                        : shownTechnical === 0 && lineBefore
                    expect({ round, ticked, line: !center.state.choices.holdTechnical }).toEqual({
                        round,
                        ticked,
                        line
                    })
                    expect(groups(changed(), 'technical').every((row) => row.ticked === line)).toBe(
                        true
                    )
                    // A moved note whose text changed waits for a tick of its
                    // own (R67): "select shown" never ticks it.
                    expect(groups(after, 'movedEdited').every((row) => !row.ticked)).toBe(true)
                    if (!ticked) {
                        expect(after.filter((row) => row.ticked)).toEqual([])
                    }
                }
            }
        }
        // With no filter, "unselect shown" leaves nothing selected, the
        // technical updates and a ticked moved note included.
        center.choose((queue, choices) => toggleRow(queue, choices, moved))
        expect(groups(changed(), 'movedEdited').every((row) => row.ticked)).toBe(true)
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                changed().map((row) => row.path),
                false
            )
        )
        expect(summaryOf(changed(), changed()).selected).toBe(0)
        expect(bulkText(bulkScope(changed(), changed()))).toBe(
            'Select shown leaves 1 note that needs a tick of its own.'
        )
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                changed().map((row) => row.path),
                true
            )
        )
        expect(summaryOf(changed(), changed()).selected).toBe(2 + technical)
    }, 120_000)

    test('a deploy that is not set on this device is a state with what to set, and a failure stays a failure', () => {
        const kind = { push: 'ok', takedown: false } as const
        const settings = {
            siteCode: '',
            target: '',
            envFile: '',
            bun: '',
            contentStore: '/stores/copy',
            attachments: '/stores/attachments'
        }
        const notSet = deployCommandOf(settings, false, false)
        const relative = deployCommandOf(
            { ...settings, siteCode: 'site', target: '/private/target.json' },
            false,
            false
        )
        if (!('error' in notSet) || !('error' in relative)) {
            throw new Error('both settings deploy nothing')
        }
        expect(deployNotSetText(reportOfNothing(notSet.error, kind))).toBe(
            'No deployment is set on this device, so nothing was deployed: the notes are in the content store, and the site shows them after the next deploy. To deploy after each publication, set the folder of the site code and the target file of the deployment in the settings of Vault Publish, section "Deploy after a push".'
        )
        expect(deployNotSetText(reportOfNothing(relative.error, kind))).toBeUndefined()
        expect(deployNotSetText(reportOfStartError('bun was not found', kind))).toBeUndefined()
        expect(deployNotSetText(reportOfRun(1, 'it broke', kind))).toBeUndefined()
        // A takedown that deployed nothing leaves its pages live: an error, with its own text.
        const takedown = reportOfNothing(notSet.error, { push: 'ok', takedown: true })
        expect(deployNotSetText(takedown)).toBeUndefined()
        expect(takedown.error).toBe(notSet.error)
        // A deployment that is set but misses another part is an error, as
        // the line of the destination says.
        const deployment = { ...settings, siteCode: '/deploy/site', target: '/private/t.json' }
        const partial = deployCommandOf({ ...deployment, attachments: '' }, false, false)
        if (!('error' in partial)) {
            throw new Error('a missing attachment storage deploys nothing')
        }
        expect(deployNotSetText(reportOfNothing(partial.error, kind))).toBeUndefined()
        // The folder of the site code is missing with another part: no deployment is set.
        const both = deployCommandOf({ ...settings, attachments: '' }, false, false)
        if (!('error' in both)) {
            throw new Error('both settings deploy nothing')
        }
        expect(deployNotSetText(reportOfNothing(both.error, kind))).toContain(
            'set the folder of the site code, the target file of the deployment and the attachment storage in the settings'
        )
    })

    test('the text of the Rust program for a deploy that is not set is the one that the rule reads', async () => {
        const source = await readFile(
            join(import.meta.dir, '..', '..', '..', '..', 'cli', 'tests', 'deploy.rs'),
            'utf8'
        )
        const texts = [...source.matchAll(/"(nothing was deployed: [^"]* not set \([^"]*\))"/gu)]
            .map((found) => found[1])
            .filter((text): text is string => text !== undefined)
        expect(texts.length).toBeGreaterThan(0)
        const kind = { push: 'ok', takedown: false } as const
        for (const text of texts) {
            expect({ text, state: deployNotSetText(reportOfNothing(text, kind)) }).toEqual({
                text,
                state: expect.stringContaining('No deployment is set on this device') as string
            })
        }
        // The same text as the logic of the plugin, for the same settings.
        const made = deployCommandOf(
            {
                siteCode: '',
                target: '/private/t.json',
                envFile: '',
                bun: '',
                contentStore: '/stores/copy',
                attachments: '/stores/attachments'
            },
            false,
            false
        )
        expect('error' in made ? made.error : undefined).toBe(texts[0])
    })

    test('the publication report says why each skipped note stays as it is live', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await center.publish()
        for (const path of [NOTE, SECOND]) {
            await appendFile(join(vault, path), '\nOne more line.\n')
        }
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 update')

        await center.publish()

        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.skipped : []).toEqual([SECOND])
        expect(report?.kind === 'publication' ? report.skipped : []).toEqual([
            { reason: 'not ticked: you unticked it', paths: [SECOND] }
        ])
    }, 60_000)

    test('a publication reads where it goes at its click, and the report names it', async () => {
        await using stores = await makeMemoryStores()
        let host = 'first.example.org'
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            destination: () =>
                Promise.resolve({
                    copy: '/stores/copy',
                    origin: 'https://git.example.org/store.git',
                    deploy: { kind: 'host', host }
                })
        })
        await center.check()
        expect(center.state.destination?.deploy).toEqual({
            kind: 'host',
            host: 'first.example.org'
        })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        host = 'second.example.org'
        await center.publish()

        const { report } = center.state
        expect(report?.kind === 'publication' ? report.destination?.deploy : undefined).toEqual({
            kind: 'host',
            host: 'second.example.org'
        })
    }, 60_000)

    test('each check reads where a publication goes, and keeps the last one when it cannot', async () => {
        await using stores = await makeMemoryStores()
        const where: Destination[] = [
            {
                copy: '/stores/copy',
                origin: 'https://git.example.org/store.git',
                deploy: { kind: 'none' }
            },
            {
                copy: '/stores/copy',
                origin: 'https://git.example.org/store.git',
                deploy: { kind: 'host', host: 'notes.example.org' }
            }
        ]
        let asked = 0
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            destination: () => {
                const found = where[asked]
                asked += 1
                return found === undefined
                    ? Promise.reject(new Error('the settings cannot be read'))
                    : Promise.resolve(found)
            }
        })
        expect(center.state.destination).toBeUndefined()

        await center.check()
        expect(center.state.destination).toEqual(where[0])
        await center.check()
        expect(center.state.destination).toEqual(where[1])
        await center.check()
        expect(center.state.destination).toEqual(where[1])
        expect(asked).toBe(3)
    }, 60_000)
})

describe('the push is the conditional write of a click (issue 232, item 4b)', () => {
    test('a ticked note that gets the ignore property between the preparation and the write is not published (rule 4)', async () => {
        await using stores = await makeMemoryStores()
        let vaultFolder = ''
        const { vault, copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            // The author adds the ignore property while the click prepares.
            started: () => {
                const file = join(vaultFolder, NOTE)
                const text = readFileSync(file, 'utf8')
                writeFileSync(file, text.replace('---\n', '---\npublish_ignore: true\n'))
            }
        })
        vaultFolder = vault
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(
            await git('--git-dir', stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
        ).not.toContain(NOTE)
        expect(center.state.error).toBeDefined()
    }, 120_000)

    test('a ticked note moved into a folder of the deny list between the preparation and the write is not published (rule 4)', async () => {
        await using stores = await makeMemoryStores()
        let vaultFolder = ''
        const { vault, copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            // The author moves the note under a guard while the click prepares.
            started: () => {
                mkdirSync(join(vaultFolder, '90 Locked Shed'), { recursive: true })
                renameSync(
                    join(vaultFolder, NOTE),
                    join(vaultFolder, '90 Locked Shed', 'Frost dates explained.md')
                )
            }
        })
        vaultFolder = vault
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(
            await git('--git-dir', stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
        ).not.toContain('Frost dates explained')
        expect(center.state.error).toBeDefined()
    }, 120_000)
})

// The changes of a note since its publication (issue 213): the published text
// in the copy of the content store against the text of the vault, read only
// when the author asks for them.
describe('the changes of a published note (issue 213)', () => {
    /** Publishes the note, then edits a line, a property and its date in the vault. */
    async function publishedThenEdited(vault: string, center: PublicationCenter): Promise<void> {
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const text = await readFile(join(vault, NOTE), 'utf8')
        await writeFile(
            join(vault, NOTE),
            text
                .replace('updated: 2031-03-07T07:02', 'updated: 2031-04-01T09:00')
                .replace('ai_generated: true', 'ai_generated: false')
                .replace('Tender plants go out after it.', 'Tender plants go out a week after it.')
        )
        await center.check()
    }

    test('gives the properties and the lines that changed, without the ignored dates', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await publishedThenEdited(vault, center)
        expect(center.state.queue?.changed).toEqual([NOTE])

        const changes = await center.changesOf(NOTE)

        expect(changes).toEqual({
            kind: 'changes',
            properties: {
                kind: 'keys',
                keys: [{ key: 'ai_generated', kind: 'changed', before: 'true', after: 'false' }]
            },
            body: [
                { kind: 'same', text: '' },
                { kind: 'same', text: '# Frost dates explained' },
                { kind: 'same', text: '' },
                {
                    kind: 'removed',
                    text: 'The last frost date is the average day of the last frost in spring. Tender plants go out after it.'
                },
                {
                    kind: 'added',
                    text: 'The last frost date is the average day of the last frost in spring. Tender plants go out a week after it.'
                }
            ]
        })
    }, 60_000)

    test('reads the published text of a moved note at its former path', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await publishedThenEdited(vault, center)
        const moved = '10 Garden/Frost dates.md'
        await renameNote(vault, center, NOTE, moved)
        await center.check()
        expect(center.state.queue?.movedEdited).toEqual([moved])

        const changes = await center.changesOf(moved)

        expect(
            changes.kind === 'changes' && changes.properties.kind === 'keys'
                ? changes.properties.keys.map((change) => change.key)
                : []
        ).toEqual(['ai_generated'])
    }, 60_000)

    test('a published text that cannot be read gives one plain line; the details go to the console', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await publishedThenEdited(vault, center)
        await rm(join(copy, 'notes', NOTE))
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const error = await center.changesOf(NOTE).then(
                () => undefined,
                (failure: unknown) => failure
            )
            // One plain sentence that advises no Refresh, which cannot bring the file back.
            expect(error instanceof Error ? error.message : undefined).toBe(
                'The changes of this note cannot be shown here, and the console of Obsidian says why.'
            )
            expect(error instanceof Error ? error.message : undefined).toBe(CHANGES_NOT_SHOWN)
            // The technical cause goes to the console only.
            const logged = String(warn.mock.calls[0]?.[0])
            expect(logged).toContain(NOTE)
            expect(logged).toContain('has no published text')
        } finally {
            warn.mockRestore()
        }
    }, 60_000)
})

describe('the edits that the view of the changes hears of (issue 213)', () => {
    test('each event of a note tells the listeners its path, until they leave', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        const heard: string[] = []
        const leave = center.onNoteChanged((path) => {
            heard.push(path)
        })
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        leave()
        center.noteChanged(SECOND, await statOf(vault, SECOND))
        expect(heard).toEqual([NOTE])
    }, 60_000)
})
