import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pageFileOf, resolve, SITE_ORIGIN, type ResolverMap } from '@dsebastien-website/resolver'
import type { AstroIntegration } from 'astro'
import { eachInPool } from '../../plugin/src/publishing/pool.ts'
import { isCloudBuild } from './build-environment.ts'
import { LLMS_FOLDER, llmsLinksOf, LLMS_PATH } from './llms.ts'
import { ownCopy, readPageSignals, signalFindings, type PageSignals } from './search-signals.ts'
import { BING_SITE_AUTH_PATH } from './site-files.ts'
import { locsOf, SITEMAP_INDEX_PATH } from './sitemaps.ts'

// The checks of a built site (IDX-04, IDX-05, NAV-07, decision R61; the
// signals for search engines of `search-signals.ts`, issue 54): every
// indexable page has a title and a description, no two indexable pages share
// a title or a description, every indexable note is reachable from the home
// page in at most four plain links, and no internal link of a page leads to
// the "not found" page or to the gone page. A missing title or description
// and a shared title stop the build. A shared description is a warning
// (decision of the author R102): two notes of the same name in two media
// types share one. A note too far from the home page and a link to no page
// are warnings (decision of the author R65): a takedown or an unpublish can
// cause them alone, and a removal must never block a build. The
// tests build in the strict mode (`SITE_CHECKS=strict`), where every finding
// stops the build, so a change of the code that breaks a rule is caught.
// Every link of the files for agents (`llms.ts`) leads to a page or a file
// of the site with no redirect (URL-13), else the build stops: those files
// are made from the same notes, so a removal cannot break them.

/** The name of the variable of the environment that gives the mode of the checks. */
export const SITE_CHECKS_MODE = 'SITE_CHECKS'

/** The most links from the home page to an indexable note (NAV-07). */
export const MOST_LINKS_TO_A_NOTE = 4

/** The most pages that the checks read at once (issue 232): 8 halve the time of a real build, 16 gain nothing more. */
const READS_AT_ONCE = 8

/** What the checks read of a built page. */
export interface BuiltPage {
    readonly title: string | undefined
    readonly description: string | undefined
    /** False when the page says `noindex`. */
    readonly indexable: boolean
    /** The targets of its plain links, as the page writes them. */
    readonly links: readonly string[]
}

/** The characters that HTML writes as entities in an attribute or a text. */
function decoded(text: string): string {
    return text
        .replace(/&#x([0-9a-f]+);/giu, (_all, hex: string) =>
            String.fromCodePoint(Number.parseInt(hex, 16))
        )
        .replace(/&#([0-9]+);/gu, (_all, digits: string) =>
            String.fromCodePoint(Number.parseInt(digits, 10))
        )
        .replaceAll('&quot;', '"')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
}

/** Where a link of a built page leads: a page of the site, the "not found" page, or something else (a file, an attachment, another site). */
export type LinkTarget =
    | { readonly kind: 'page'; readonly file: string }
    | { readonly kind: 'missing' }
    | { readonly kind: 'other' }

/** A link as a page writes it, read from the table of the links of the pages, or copied into it. */
function keptLink(written: string, links: Map<string, string>): string {
    let link = links.get(written)
    if (link === undefined) {
        const copy = ownCopy(written)
        link = decoded(copy)
        links.set(copy, link)
    }
    return link
}

/**
 * Reads the parts of a built page that the checks need, as copies (issue 232).
 *
 * @param links the links of the pages read before, by the text that a page
 * writes: the pages of a build share it, so each link is kept once
 */
export function readBuiltPage(html: string, links = new Map<string, string>()): BuiltPage {
    const title = /<title>([^<]*)<\/title>/u.exec(html)?.[1]
    const description = /<meta name="description" content="([^"]*)"/u.exec(html)?.[1]
    const robots = /<meta name="robots" content="([^"]*)"/u.exec(html)?.[1] ?? ''
    return {
        title: title === undefined ? undefined : decoded(ownCopy(title)),
        description: description === undefined ? undefined : decoded(ownCopy(description)),
        indexable: !robots.split(',').some((part) => part.trim() === 'noindex'),
        links: [...html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/gu)].map((match) =>
            keptLink(match[1] ?? '', links)
        )
    }
}

/** The findings of the checks: the ones that stop every build, and the warnings. */
export interface Findings {
    readonly stops: readonly string[]
    readonly warnings: readonly string[]
}

/**
 * The findings of the checks on the pages of a site, by their files.
 *
 * @param pages the built pages, by file
 * @param home the file of the home page
 * @param notes the files of the note pages
 * @param targetOf where a link leads
 * @param hideLinks true for a log that others can read (issue 290): a link that
 * leads to no page can name a note that is not public, so only their count
 */
export function siteFindings(
    pages: ReadonlyMap<string, BuiltPage>,
    home: string,
    notes: ReadonlySet<string>,
    targetOf: (link: string) => LinkTarget,
    hideLinks = false
): Findings {
    const stops: string[] = []
    const warnings: string[] = []
    const targets = new Map<string, LinkTarget>()
    const target = (link: string): LinkTarget => {
        const known = targets.get(link) ?? targetOf(link)
        targets.set(link, known)
        return known
    }
    const titles = new Map<string, string>()
    const descriptions = new Map<string, string[]>()
    for (const [file, page] of pages) {
        if (!page.indexable) continue
        if (page.title === undefined || page.title.trim() === '') {
            stops.push(`${file} has no title`)
        } else if (titles.has(page.title)) {
            stops.push(
                `${file} and ${titles.get(page.title) ?? ''} share the title "${page.title}"`
            )
        } else {
            titles.set(page.title, file)
        }
        if (page.description === undefined || page.description.trim() === '') {
            stops.push(`${file} has no description`)
        } else {
            descriptions.set(page.description, [
                ...(descriptions.get(page.description) ?? []),
                file
            ])
        }
    }
    // A shared description is a warning, one for each group (R102): two notes
    // of the same name (a film and a board game) can only share one.
    for (const [description, files] of descriptions) {
        if (files.length > 1) {
            warnings.push(
                `${String(files.length)} pages share the description "${description}" (IDX-04): ${files.join(', ')}`
            )
        }
    }
    // A link to the "not found" page, from any page: a reader would follow it.
    for (const [file, page] of pages) {
        const missing = [...new Set(page.links)].filter((link) => target(link).kind === 'missing')
        if (hideLinks && missing.length > 0) {
            warnings.push(`${file} has ${String(missing.length)} link(s) that lead to no page`)
        } else {
            warnings.push(
                ...missing.map((link) => `${file} links to "${link}", which leads to no page`)
            )
        }
    }
    // The plain links from the home page, one step at a time (NAV-07).
    const depth = new Map([[home, 0]])
    let step = [home]
    for (let links = 1; links <= MOST_LINKS_TO_A_NOTE && step.length > 0; links++) {
        const next: string[] = []
        for (const file of step) {
            for (const link of pages.get(file)?.links ?? []) {
                const to = target(link)
                if (to.kind === 'page' && pages.has(to.file) && !depth.has(to.file)) {
                    depth.set(to.file, links)
                    next.push(to.file)
                }
            }
        }
        step = next
    }
    for (const file of notes) {
        if (pages.get(file)?.indexable === true && !depth.has(file)) {
            warnings.push(
                `${file} is an indexable note that the home page does not reach in ${String(MOST_LINKS_TO_A_NOTE)} links`
            )
        }
    }
    return { stops, warnings }
}

/**
 * The verdict on the findings of a build: it throws when a finding stops the
 * build, and in the strict mode of the tests also on a warning. Else each
 * warning goes to the logger.
 */
export function judgeFindings(
    findings: Findings,
    strict: boolean,
    logger: { warn(text: string): void }
): void {
    const stops = strict ? [...findings.stops, ...findings.warnings] : findings.stops
    if (stops.length > 0) {
        throw new Error(
            `the built site breaks ${String(stops.length)} rule(s) of IDX-04, IDX-05, IDX-10, IDX-30, NAV-07 and its links:\n${stops.slice(0, 20).join('\n')}`
        )
    }
    for (const warning of findings.warnings) {
        logger.warn(warning)
    }
}

/**
 * The links of the files for agents that do not answer 200 at once (URL-13):
 * a link to another origin, a redirect or no page.
 *
 * @param texts the text of each file for agents, by its file
 */
export function agentFileFindings(
    texts: ReadonlyMap<string, string>,
    origin: string,
    map: ResolverMap
): string[] {
    const stops: string[] = []
    for (const [file, text] of texts) {
        for (const link of llmsLinksOf(text)) {
            const url = URL.parse(link)
            if (url?.origin !== origin) {
                stops.push(`${file} links to "${link}", which is not on the site`)
                continue
            }
            const resolution = resolve(url.pathname, map)
            if (resolution.kind !== 'page' && resolution.kind !== 'file') {
                stops.push(`${file} links to "${link}", which answers ${resolution.kind}`)
            }
        }
    }
    return stops
}

/** Where a link of a page leads, through the resolver, after one redirect at most. */
export function fileOfLink(link: string, map: ResolverMap): LinkTarget {
    if (!link.startsWith('/') || link.startsWith('//')) {
        return { kind: 'other' }
    }
    const path = link.split('#')[0]?.split('?')[0] ?? ''
    const first = resolve(path, map)
    const resolution = first.kind === 'redirect' ? resolve(first.location, map) : first
    switch (resolution.kind) {
        case 'page':
            return { kind: 'page', file: resolution.file }
        // The gone page of an unpublished note is no page to link to (R64).
        case 'not-found':
        case 'gone':
            return { kind: 'missing' }
        default:
            return { kind: 'other' }
    }
}

/**
 * The address that a raw link of a note to an address of the site leads to
 * (issue 98): the address as written when a page, a file or an attachment
 * answers it, the canonical path with the rest of the address after a
 * redirect, else `undefined`: no page, the gone page, the "not found" page
 * that names several notes, or a redirect to a second redirect (only one is
 * followed). The page step makes plain text of such a link.
 */
export function hrefOfAddress(address: string, map: ResolverMap): string | undefined {
    if (!address.startsWith('/') || address.startsWith('//')) {
        return undefined
    }
    const end = address.search(/[?#]/u)
    const path = end === -1 ? address : address.slice(0, end)
    const rest = end === -1 ? '' : address.slice(end)
    const first = resolve(path, map)
    const resolution = first.kind === 'redirect' ? resolve(first.location, map) : first
    if (!['page', 'file', 'attachment'].includes(resolution.kind)) {
        return undefined
    }
    return `${first.kind === 'redirect' ? first.location : path}${rest}`
}

/** The checks of the built site, after a build. */
export function siteChecks(): AstroIntegration {
    return {
        name: 'site-checks',
        hooks: {
            'astro:build:done': async ({ dir, logger }) => {
                const output = fileURLToPath(dir)
                const map = JSON.parse(
                    await readFile(join(output, '-', 'resolver-map.json'), 'utf8')
                ) as ResolverMap
                const pages = new Map<string, BuiltPage>()
                const signals = new Map<string, PageSignals>()
                // Issue 232: the pages are read 8 at once and taken in their
                // order; each kept text is a copy, and each link is kept once
                // for all pages, so no page stays in memory.
                const links = new Map<string, string>()
                await eachInPool(
                    [...new Set(Object.values(map.pages).map(pageFileOf))],
                    async (file) => ({ file, html: await readFile(join(output, file), 'utf8') }),
                    ({ file, html }) => {
                        pages.set(file, readBuiltPage(html, links))
                        signals.set(file, readPageSignals(html))
                    },
                    READS_AT_ONCE
                )
                // The sitemap index names each sitemap file of the map (issue 54).
                const sitemaps = new Map<string, string[]>()
                const index = locsOf(
                    await readFile(join(output, SITEMAP_INDEX_PATH.slice(1)), 'utf8')
                )
                const files = Object.entries(map.files ?? {})
                    .filter(
                        ([path, file]) =>
                            file.type === 'xml' &&
                            path !== SITEMAP_INDEX_PATH &&
                            path !== BING_SITE_AUTH_PATH
                    )
                    .map(([path]) => new URL(path, SITE_ORIGIN).href)
                const sitemapStops =
                    index.join(' ') === files.join(' ')
                        ? []
                        : [`the sitemap index names ${index.join(', ')}, not ${files.join(', ')}`]
                for (const url of files) {
                    const name = new URL(url).pathname.slice(1)
                    sitemaps.set(name, locsOf(await readFile(join(output, name), 'utf8')))
                }
                // The files for agents (issue 10).
                const agentFiles = new Map<string, string>()
                for (const path of Object.keys(map.files ?? {})) {
                    if (path === LLMS_PATH || path.startsWith(LLMS_FOLDER)) {
                        const name = path.slice(1)
                        agentFiles.set(name, await readFile(join(output, name), 'utf8'))
                    }
                }
                // The "not found" page is no path of the map, but a reader follows its links.
                if (map.notFound !== undefined) {
                    pages.set(
                        map.notFound,
                        readBuiltPage(await readFile(join(output, map.notFound), 'utf8'), links)
                    )
                }
                // The pages of the notes and of the canvases (issue 173): each
                // indexable one is within reach of the home page (NAV-07).
                const notes = new Set(
                    [...pages.keys()].filter(
                        (file) => file.startsWith('-/note/') || file.startsWith('-/canvas/')
                    )
                )
                const found = siteFindings(
                    pages,
                    pageFileOf(map.pages['/'] ?? 'index.html'),
                    notes,
                    (link) => fileOfLink(link, map),
                    isCloudBuild()
                )
                const findings: Findings = {
                    stops: [
                        ...found.stops,
                        ...sitemapStops,
                        ...agentFileFindings(agentFiles, new URL(SITE_ORIGIN).origin, map),
                        ...signalFindings(signals, new URL(SITE_ORIGIN).origin, map, sitemaps)
                    ],
                    warnings: found.warnings
                }
                judgeFindings(findings, process.env[SITE_CHECKS_MODE] === 'strict', logger)
                logger.info(
                    findings.warnings.length === 0
                        ? `${String(pages.size)} pages: titles and descriptions unique, every indexable note within ${String(MOST_LINKS_TO_A_NOTE)} links of the home page, no link to a missing page`
                        : `${String(pages.size)} pages: titles unique, ${String(findings.warnings.length)} warning(s) of the shared descriptions (IDX-04), NAV-07 and the links`
                )
            }
        }
    }
}
