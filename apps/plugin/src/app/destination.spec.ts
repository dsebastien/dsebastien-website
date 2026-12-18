import { describe, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gitEnvironment, makeContentStoreCopy, makeTestStores } from '@dsebastien-website/testing'
import {
    deployDestinationOf,
    destinationOf,
    destinationText,
    hostOfTarget,
    ORIGIN_NOT_SHOWN,
    withoutSecrets
} from './destination.ts'
import type { DeviceSettings } from './settings.ts'

// Where a publication goes (issue 154): the copy of the content store, its
// origin with no secret, and the deployment that follows, or none.

/** A fake secret, made at run time (never stored as text). */
const SECRET = ['fake', 'secret', String(Date.now())].join('-')

const NO_SETTINGS: DeviceSettings = {
    contentStore: '',
    attachmentStorage: '',
    git: '',
    siteCode: '',
    deployTarget: '',
    deployEnvFile: '',
    bun: '',
    deployTimeout: '',
    logGroups: ''
}

async function git(...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'ignore' })
    expect(await child.exited).toBe(0)
}

describe('the origin of the copy, with no secret', () => {
    test('takes the user name, the password, the query and the fragment of a URL away', () => {
        expect(withoutSecrets(`https://someone:${SECRET}@git.example.org/notes/store.git\n`)).toBe(
            'https://git.example.org/notes/store.git'
        )
        expect(withoutSecrets(`https://${SECRET}@git.example.org/store.git`)).toBe(
            'https://git.example.org/store.git'
        )
        expect(withoutSecrets(`https://a:b@c@git.example.org/store`)).toBe(
            'https://git.example.org/store'
        )
        expect(
            withoutSecrets(`https://git.example.org/store.git?access_token=${SECRET}#${SECRET}`)
        ).toBe('https://git.example.org/store.git')
        expect(withoutSecrets(`ssh://git@git.example.org:22/store.git`)).toBe(
            'ssh://git.example.org:22/store.git'
        )
        expect(withoutSecrets('https://git.example.org')).toBe('https://git.example.org')
    })

    test('takes the user name of the form of scp away, and keeps a path of a folder', () => {
        expect(withoutSecrets('git@git.example.org:notes/store.git')).toBe(
            'git.example.org:notes/store.git'
        )
        expect(withoutSecrets('git.example.org:notes/store.git')).toBe(
            'git.example.org:notes/store.git'
        )
        expect(withoutSecrets('C:\\stores\\content.git')).toBe('C:\\stores\\content.git')
        expect(withoutSecrets('/home/me@work/store.git')).toBe('/home/me@work/store.git')
        expect(withoutSecrets('C:/stores/a@b/content.git')).toBe('C:/stores/a@b/content.git')
        expect(withoutSecrets('\\\\server\\share\\content.git')).toBe(
            '\\\\server\\share\\content.git'
        )
        expect(withoutSecrets('../content.git')).toBe('../content.git')
    })

    test('takes everything up to the last @ away, in every form, and stops at a control character (review)', () => {
        const cases: [string, string][] = [
            // A password with an unencoded slash cannot be cut safely.
            [`https://user:pa/${SECRET}@git.example.org/o/r.git`, ORIGIN_NOT_SHOWN],
            [`https://user:p%40${SECRET}@git.example.org/r`, 'https://git.example.org/r'],
            [`https://u@h:${SECRET}@git.example.org/r`, 'https://git.example.org/r'],
            [`user:${SECRET}@git.example.org/o/r.git`, 'git.example.org/o/r.git'],
            [`${SECRET}@git.example.org:o/r.git`, 'git.example.org:o/r.git'],
            [`git.example.org:o/r.git?${SECRET}`, 'git.example.org:o/r.git'],
            [`git@git.example.org:o/r.git#${SECRET}`, 'git.example.org:o/r.git'],
            [`ssh://git@git.example.org/o/r.git?${SECRET}`, 'ssh://git.example.org/o/r.git'],
            [`https://git.example.org?x=a@b/${SECRET}`, 'https://git.example.org'],
            [`https://git.example.org/r.git\n${SECRET}`, 'https://git.example.org/r.git'],
            [`https://u:${SECRET}@git.example.org\r`, 'https://git.example.org'],
            [`git+https://u:${SECRET}@git.example.org/r`, 'git+https://git.example.org/r'],
            [`https:\\\\u:${SECRET}@git.example.org/r`, 'https://git.example.org/r'],
            [`https:/u:${SECRET}@git.example.org/r`, 'https://git.example.org/r'],
            [`file://user:${SECRET}@host/p`, 'file://host/p'],
            [`https://u:${SECRET}@[::1]:8080/r.git`, 'https://[::1]:8080/r.git'],
            ['git@[::1]:o/r.git', '[::1]:o/r.git'],
            [`<img src=x onerror=1>@h:p`, 'h:p'],
            [`https://u:${SECRET}@<b>/r`, ORIGIN_NOT_SHOWN],
            [`\u0000${SECRET}`, ORIGIN_NOT_SHOWN],
            // The @ of a URL is looked for in its authority only (second look).
            ['https://git.example.org/r@main', 'https://git.example.org/r@main'],
            ['https://git.example.org/org/r@v2', 'https://git.example.org/org/r@v2'],
            ['https://git.example.org:8443/org/r@v2', 'https://git.example.org:8443/org/r@v2'],
            [`https://user:${SECRET}@git.example.org/org/r@v2`, 'https://git.example.org/org/r@v2'],
            ['file:///C:/repo', 'file:///C:/repo'],
            ['file:///srv/store.git', 'file:///srv/store.git'],
            [`\\server-share@${SECRET}\r`, ORIGIN_NOT_SHOWN],
            [SECRET, ORIGIN_NOT_SHOWN]
        ]
        for (const [remote, shown] of cases) {
            expect({ remote, shown: withoutSecrets(remote) }).toEqual({ remote, shown })
            expect(withoutSecrets(remote)).not.toContain(SECRET)
        }
    })
})

describe('the deployment that follows a push', () => {
    const SET: DeviceSettings = {
        ...NO_SETTINGS,
        contentStore: '/stores/copy',
        attachmentStorage: '/stores/attachments',
        siteCode: '/deploy/site',
        deployTarget: '/private/target.json'
    }

    test('is none when the folder of the site code or the target file is not set', async () => {
        expect(await deployDestinationOf(NO_SETTINGS, false)).toEqual({ kind: 'none' })
        expect(await deployDestinationOf({ ...SET, siteCode: ' ' }, false)).toEqual({
            kind: 'none'
        })
        expect(await deployDestinationOf({ ...SET, deployTarget: '' }, false)).toEqual({
            kind: 'none'
        })
    })

    test('names the host of the target file, and reads nothing else of it', async () => {
        const read = (path: string): Promise<string> => {
            expect(path).toBe('/private/target.json')
            return Promise.resolve(
                JSON.stringify({ accountId: SECRET, host: 'notes.example.org', zone: 'x' })
            )
        }
        expect(await deployDestinationOf(SET, false, read)).toEqual({
            kind: 'host',
            host: 'notes.example.org'
        })
    })

    test('says why a deploy that is set cannot run, or has no host', async () => {
        expect(await deployDestinationOf({ ...SET, siteCode: 'site' }, false)).toEqual({
            kind: 'unknown',
            reason: 'the folder of the site code must be an absolute path: "site"'
        })
        expect(
            await deployDestinationOf(SET, false, () => Promise.reject(new Error(SECRET)))
        ).toEqual({ kind: 'unknown', reason: 'the target file of the deployment cannot be read' })
        expect(hostOfTarget('{')).toEqual({
            reason: 'the target file of the deployment is not JSON'
        })
        const unread = { reason: 'the host of the target file of the deployment cannot be read' }
        for (const host of [
            '',
            SECRET.toUpperCase(),
            `u:${SECRET}@notes.example.org`,
            '<b>x</b>\nfoo',
            'notes.example.org\n',
            `${'a'.repeat(250)}.example.org`,
            'localhost'
        ]) {
            expect(hostOfTarget(JSON.stringify({ host }))).toEqual(unread)
        }
        expect(hostOfTarget(JSON.stringify({ host: 'notes.example.org' }))).toEqual({
            host: 'notes.example.org'
        })
    })
})

describe('the line of the destination', () => {
    test('names the copy, its origin and the host of the deployment', () => {
        expect(
            destinationText({
                copy: '/stores/copy',
                origin: 'https://git.example.org/store.git',
                deploy: { kind: 'host', host: 'notes.example.org' }
            })
        ).toBe(
            'Publishes into the content store "/stores/copy" (origin "https://git.example.org/store.git"), then a deployment to "notes.example.org".'
        )
    })

    test('says that the notes go into the content store only when no deploy is set', () => {
        expect(
            destinationText({ copy: '/stores/copy', origin: undefined, deploy: { kind: 'none' } })
        ).toBe(
            'Publishes into the content store "/stores/copy" (its origin cannot be read). No deployment is set on this device: the notes go into the content store only.'
        )
    })

    test('reads the origin of a real copy with git, with no secret, and the host of a real target file', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await git(
            '-C',
            copy,
            'remote',
            'set-url',
            'origin',
            `https://someone:${SECRET}@git.example.org/store.git?token=${SECRET}`
        )
        // The push goes to the push URL when the copy has one.
        await git(
            '-C',
            copy,
            'config',
            'remote.origin.pushurl',
            `https://someone:${SECRET}@push.example.org/store.git`
        )
        const target = join(stores.root, 'target.json')
        await writeFile(target, JSON.stringify({ host: 'notes.example.org', accountId: SECRET }))
        const settings: DeviceSettings = {
            ...NO_SETTINGS,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            siteCode: stores.root,
            deployTarget: target
        }

        const destination = await destinationOf(settings)

        expect(destination).toEqual({
            copy,
            origin: 'https://push.example.org/store.git',
            deploy: { kind: 'host', host: 'notes.example.org' }
        })
        expect(destinationText(destination)).not.toContain(SECRET)
        expect(await destinationOf({ ...settings, contentStore: stores.contentStore })).toEqual({
            copy: stores.contentStore,
            origin: undefined,
            deploy: { kind: 'host', host: 'notes.example.org' }
        })
    })
})
