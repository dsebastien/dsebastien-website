import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { HOST_NAME } from '../../../site/src/host-name.ts'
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

/** What the line shows of an origin that cannot be read with confidence. */
export const ORIGIN_NOT_SHOWN = 'an origin that cannot be shown'

/** A plain path of a folder: absolute on Unix, a drive or a network path on Windows, or relative. */
const LOCAL_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/])/u

/** A host (a name or an address between brackets), a port or the path of scp, then a path. */
const ORIGIN_REST =
    /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::[^\s/@]*)?(?:\/[^\s@]*)?$/u

/**
 * The origin of a copy with no secret (issue 154), by one strict rule. A
 * plain path of a folder stays as it is. Anything else (a URL, the form of
 * scp, a form with no scheme) loses its query and its fragment, then
 * everything up to the last `@`, so a user name, a password or a token goes,
 * also with a `/` in it. The text stops at its first control character. A
 * rest that is not a host and a path shows as `ORIGIN_NOT_SHOWN`.
 */
export function withoutSecrets(remote: string): string {
    const text =
        remote
            .trim()
            .split(/\p{Cc}/u)[0]
            ?.trim() ?? ''
    if (text === '') {
        return ORIGIN_NOT_SHOWN
    }
    if (LOCAL_PATH.test(text) && !text.includes('://')) {
        return text
    }
    const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:[\\/]+/u.exec(text)
    const prefix = scheme === null ? '' : `${scheme[0].replace(/[\\/]+$/u, '')}//`
    const rest = text.slice(scheme === null ? 0 : scheme[0].length).split(/[?#]/u)[0] ?? ''
    const host = rest.slice(rest.lastIndexOf('@') + 1)
    // With no scheme, a host alone is no origin: a bare word can be a token.
    const shown = ORIGIN_REST.test(host) && (scheme !== null || /[:/]/u.test(host))
    return shown ? `${prefix}${host}` : ORIGIN_NOT_SHOWN
}

/**
 * The host of a target file of the deployment (its field `host`), only in
 * the form that the deploy accepts (`HOST_NAME` of the site, which also caps
 * its length and has no control character), or why it cannot be read: any
 * other text of that field is never shown.
 */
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
    return typeof host === 'string' && HOST_NAME.test(host)
        ? { host }
        : { reason: 'the host of the target file of the deployment cannot be read' }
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

/** The origin of the copy where a push goes (its push URL), with no secret; `undefined` when git cannot give it. */
export function originOf(copy: string, git: string): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            git,
            ['-C', copy, 'remote', 'get-url', '--push', 'origin'],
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
