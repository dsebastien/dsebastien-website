import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import type { AstroIntegration } from 'astro'
import { eachInPool } from '../../../plugin/src/publishing/pool.ts'
import type { SitePart } from './part.ts'

// The prefix of a part in the built files (prototype of issue 309). The build
// writes addresses of the root; this step puts the prefix in front of each one
// in the pages, the scripts, the styles and the data files. What the site at
// the root serves for both parts stays as it is: the attachments, the MCP
// server, the endpoint of the reports and the files of `/.well-known/`.

/** The addresses that every part takes from the site at the root. */
const SHARED = String.raw`(?!-\/attachments\/|-\/mcp\b|-\/csp-report\b|\.well-known\/)`

/** The attributes of the pages that hold an address of the site. */
const ATTRIBUTE = new RegExp(
    String.raw`(\s(?:href|src|action|poster|data-folders-note|data-folders-data|data-titles|data-full-text|data-graph-data)=")\/(?!\/)${SHARED}`,
    'gu'
)

/** An absolute address of the site in an attribute, or alone in a text file. */
const ABSOLUTE = new RegExp(`${SITE_ORIGIN.replaceAll('.', String.raw`\.`)}/${SHARED}`, 'gu')
const ABSOLUTE_ATTRIBUTE = new RegExp(
    String.raw`(\s(?:href|content)=")${SITE_ORIGIN.replaceAll('.', String.raw`\.`)}\/${SHARED}`,
    'gu'
)

/** An address of a generated file as a literal of a script. */
const LITERAL = new RegExp(String.raw`(["'\x60])\/(?=(?:-|_astro)\/)${SHARED}`, 'gu')

/** A file address in a style sheet. */
const STYLE = /(url\(["']?)\/(?=_astro\/)/gu

/** The text of a page with the prefix in front of its addresses. */
export function prefixedPage(html: string, prefix: string): string {
    return html
        .replace(ATTRIBUTE, `$1${prefix}/`)
        .replace(ABSOLUTE_ATTRIBUTE, `$1${SITE_ORIGIN}${prefix}/`)
        .replace(LITERAL, `$1${prefix}/`)
}

/** The text of a script or a style sheet with the prefix. */
export function prefixedScript(text: string, prefix: string): string {
    return text.replace(LITERAL, `$1${prefix}/`).replace(STYLE, `$1${prefix}/`)
}

/**
 * The script by which Vite loads the files of an import ahead. It makes each
 * address from a name and a slash, so no literal shows it. A build with
 * another form of it stops: the files would load from the root, in silence.
 */
export function prefixedPreload(text: string, prefix: string): string {
    const parts = text.split('return`/`+')
    if (parts.length !== 2) throw new Error('the preload helper of Vite has another form')
    return prefixedScript(parts.join(`return\`${prefix}/\`+`), prefix)
}

/** A text file for machines (a sitemap, an index for agents) with the prefix in its absolute addresses. */
export function prefixedText(text: string, prefix: string): string {
    return text.replace(ABSOLUTE, `${SITE_ORIGIN}${prefix}/`)
}

/** A JSON value with the prefix in front of each text that is an address. */
function prefixedValue(value: unknown, prefix: string): unknown {
    if (typeof value === 'string') return /^\/[^/]/u.test(value) ? `${prefix}${value}` : value
    if (Array.isArray(value)) return value.map((item) => prefixedValue(item, prefix))
    if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, prefixedValue(item, prefix)])
        )
    }
    return value
}

/** The data files whose texts that start with `/` are addresses. */
const DATA =
    /^-\/(?:search\/(?:titles|random)\/|folders\/|graph\/data\.json$|manifest\.webmanifest$)/u

/** How a file of the output gets the prefix; `undefined` for a file that holds no address. */
function rewriterOf(name: string): ((text: string, prefix: string) => string) | undefined {
    if (name.endsWith('.html')) return prefixedPage
    if (/^_astro\/preload-helper\.[^/]+\.js$/u.test(name)) return prefixedPreload
    if (/^_astro\/[^/]+\.(?:js|css)$/u.test(name) || name === '-/sw.js') return prefixedScript
    if (DATA.test(name)) {
        return (text, prefix) => JSON.stringify(prefixedValue(JSON.parse(text), prefix))
    }
    if (/^[^/]+\.(?:xml|txt)$/u.test(name) || /^-\/(?:llms\/|home\.md$)/u.test(name)) {
        return prefixedText
    }
    return undefined
}

/** The files that the step reads and writes at once. */
const FILES_AT_ONCE = 8

/** Puts the prefix into the files of an output. Gives the number of the files that changed. */
export async function prefixOutput(output: string, prefix: string): Promise<number> {
    const entries = await readdir(output, { recursive: true, withFileTypes: true })
    const names = entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
            join(entry.parentPath, entry.name)
                .slice(output.length)
                .replaceAll('\\', '/')
                .replace(/^\//u, '')
        )
        .filter((name) => rewriterOf(name) !== undefined)
    let changed = 0
    await eachInPool(
        names,
        async (name) => {
            const file = join(output, name)
            const text = await readFile(file, 'utf8')
            const next = rewriterOf(name)?.(text, prefix) ?? text
            if (next === text) return false
            await writeFile(file, next)
            return true
        },
        (wrote) => {
            if (wrote) changed += 1
        },
        FILES_AT_ONCE
    )
    return changed
}

/** The integration of the step. It runs after the checks of the site, which read the addresses of the root. */
export function partPrefix(part: SitePart): AstroIntegration {
    return {
        name: 'part-prefix',
        hooks: {
            'astro:build:done': async ({ dir, logger }) => {
                const changed = await prefixOutput(fileURLToPath(dir), part.prefix)
                logger.info(`the prefix ${part.prefix} is in ${String(changed)} files`)
            }
        }
    }
}
