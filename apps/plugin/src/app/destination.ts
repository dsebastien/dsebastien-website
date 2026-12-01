import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { deployCommandOf } from '../publishing/deploy.ts'
import { childEnvironment, deploySettingsOf } from './deploy.ts'
import type { DeviceSettings } from './settings.ts'

// Where a publication goes (issue 154): the content store that receives it
// (the folder of its copy on this device and the origin of that copy) and
// what follows it (a deployment to the host of the target file, or none).
// The view shows it beside the publish button and in a dry run, so a click
// is never a guess. It never shows a secret: the user name, the password, a
// token, the query and the fragment of the origin are taken away, and of the
// target file only its host is read.

/** What follows a push on this device. */
export type DeployDestination =
    /** The deploy is not set on this device: the notes go into the content store only. */
    | { readonly kind: 'none' }
    /** A deployment to this host follows. */
    | { readonly kind: 'host'; readonly host: string }
    /** A deploy is set, but it cannot run, or its host cannot be read: the reason. */
    | { readonly kind: 'unknown'; readonly reason: string }

/** Where a publication of this device goes. */
export interface Destination {
    /** The folder of the copy of the content store on this device. */
    readonly copy: string
    /** The origin of the copy, with no secret, or `undefined` when it cannot be read. */
    readonly origin: string | undefined
    readonly deploy: DeployDestination
}

/**
 * The origin of a copy with no secret: a URL loses its user name, its
 * password, its query and its fragment; the form `user@host:path` of ssh
 * loses its user name. A path of a folder stays as it is.
 */
export function withoutSecrets(remote: string): string {
    const text = remote.trim()
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(text)
    if (scheme !== null) {
        const rest = text.slice(scheme[0].length)
        // The authority ends at the first slash; its user part at its last @.
        const slash = rest.search(/[/?#]/u)
        const authority = slash === -1 ? rest : rest.slice(0, slash)
        const path = slash === -1 ? '' : rest.slice(slash)
        const host = authority.slice(authority.lastIndexOf('@') + 1)
        const cut = path.search(/[?#]/u)
        return `${scheme[0]}${host}${cut === -1 ? path : path.slice(0, cut)}`
    }
    // The form of scp: [user@]host:path, with no slash before the colon.
    const scp = /^[^/\\:]*@([^/\\:]+:.*)$/u.exec(text)
    if (scp?.[1] !== undefined && !/^[a-z]:[\\/]/iu.test(text)) {
        return scp[1]
    }
    return text
}

/** The host of a target file of the deployment (its field `host`), or why it cannot be read. */
export function hostOfTarget(text: string): { host: string } | { reason: string } {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        return { reason: 'the target file of the deployment is not JSON' }
    }
    const host =
        typeof value === 'object' && value !== null
            ? (value as Record<string, unknown>)['host']
            : undefined
    return typeof host === 'string' && host.trim() !== ''
        ? { host: host.trim() }
        : { reason: 'the target file of the deployment names no host' }
}

/**
 * The deploy of the settings: none when a setting that a deploy needs is not
 * set, else the host of the target file, or why the deploy cannot run.
 */
export async function deployDestinationOf(
    settings: DeviceSettings,
    windows: boolean,
    read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')
): Promise<DeployDestination> {
    const deploy = deploySettingsOf(settings)
    if (deploy.siteCode === '' || deploy.target === '') {
        return { kind: 'none' }
    }
    const made = deployCommandOf(deploy, false, windows)
    if ('error' in made) {
        return { kind: 'unknown', reason: made.error.replace(/^nothing was deployed: /u, '') }
    }
    let text: string
    try {
        text = await read(deploy.target)
    } catch {
        return { kind: 'unknown', reason: 'the target file of the deployment cannot be read' }
    }
    const found = hostOfTarget(text)
    return 'host' in found ? { kind: 'host', host: found.host } : { kind: 'unknown', ...found }
}

/** The origin of the copy, as git gives it, with no secret; `undefined` when git cannot give it. */
export function originOf(copy: string, git: string): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            git,
            ['-C', copy, 'remote', 'get-url', 'origin'],
            { env: childEnvironment(process.env, []), windowsHide: true, timeout: 10_000 },
            (error, stdout) => {
                resolve(error === null && stdout.trim() !== '' ? withoutSecrets(stdout) : undefined)
            }
        )
    })
}

/** Where a publication of this device goes, from its settings. */
export async function destinationOf(
    settings: DeviceSettings,
    windows = process.platform === 'win32'
): Promise<Destination> {
    const copy = settings.contentStore.trim()
    const git = settings.git.trim() === '' ? 'git' : settings.git.trim()
    const [origin, deploy] = await Promise.all([
        copy === '' ? Promise.resolve(undefined) : originOf(copy, git),
        deployDestinationOf(settings, windows)
    ])
    return { copy, origin, deploy }
}

/**
 * The line that says where a publication goes, for the publish button and a
 * dry run. The names are between double quotes, so the view isolates them.
 */
export function destinationText(destination: Destination): string {
    const origin =
        destination.origin === undefined
            ? 'its origin cannot be read'
            : `origin "${destination.origin}"`
    const store = `Publishes into the content store "${destination.copy}" (${origin})`
    switch (destination.deploy.kind) {
        case 'host':
            return `${store}, then a deployment to "${destination.deploy.host}".`
        case 'none':
            return `${store}. No deployment is set on this device: the notes go into the content store only.`
        case 'unknown':
            return `${store}. A deployment is set on this device, but ${destination.deploy.reason}: the notes go into the content store, and the deploy report will say why nothing was deployed.`
    }
}
