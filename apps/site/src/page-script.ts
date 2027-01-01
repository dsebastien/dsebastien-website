import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AstroIntegration } from 'astro'
import { ctaScript } from './ads/cta.ts'
import { pageViewScript } from './analytics/analytics.ts'
import { videoPlayerScript } from './link-previews/player.ts'
import { listViewScript } from './list-view.ts'
import { modeSwitchScript } from './mode.ts'
import { noteSheetsScript } from './note-sheets.ts'
import { propertiesScript } from './properties-panel.ts'
import { readerScript } from './reader.ts'
import { randomNoteScript } from './random-note.ts'
import { oldAnchorScript } from './rendering/anchors.ts'
import { sectionLinkScript } from './rendering/section-links.ts'
import { sectionBarScript } from './section-bar.ts'
import { shareScript } from './share.ts'

// The shared script of the pages (issue 232): the scripts that need not run
// before the first paint, in one file that the browser keeps between pages,
// in place of the same inline text in every page. Only the
// scripts of the first paint stay inline: the mode (`modeScript`) and the
// reader mode of a note page (`readerHeadScript`).
//
// The file is a classic script with `defer`, in the head before the script of
// the analytics: it runs when the page is parsed, before that script and
// before every module of the page, so the parts run in the order of the
// inline scripts that they replace, and the page view is in the queue before
// the analytics script reads it (business rule 9). Each part runs only on a
// page that names it in `data-parts`, as each inline script ran only on its
// page. The name of the file holds a hash of its text, so the host keeps it
// for a year (`/_astro/`).

/** The parts of the shared script, in the order in which they run. */
export const PAGE_PARTS = [
    'page-view',
    'not-found-view',
    'gone-view',
    'properties',
    'section-bar',
    'old-anchor',
    'reader',
    'note-sheets',
    'cta',
    'video-player',
    'section-links',
    'share',
    'list-view',
    'random',
    'mode-switch'
] as const

export type PagePart = (typeof PAGE_PARTS)[number]

/** The text of each part: one block each, so no part declares a global name. */
export const PART_SCRIPTS: Readonly<Record<PagePart, string>> = {
    'page-view': pageViewScript('page'),
    'not-found-view': pageViewScript('not-found'),
    'gone-view': pageViewScript('gone'),
    'properties': propertiesScript,
    'section-bar': sectionBarScript,
    'old-anchor': oldAnchorScript,
    'reader': readerScript,
    'note-sheets': noteSheetsScript,
    'cta': ctaScript,
    'video-player': videoPlayerScript,
    'section-links': sectionLinkScript,
    'share': shareScript,
    'list-view': listViewScript,
    'random': randomNoteScript(),
    'mode-switch': modeSwitchScript
}

/** The text of the shared script. */
export const pageScript = `{
    const parts = (document.currentScript?.dataset.parts ?? '').split(' ')
${PAGE_PARTS.map((part) => `    if (parts.includes(${JSON.stringify(part)})) ${PART_SCRIPTS[part]}`).join('\n')}
}
`

/** The address of the shared script: its name holds the first 8 characters of its hash, as a chunk of the bundler. */
export const PAGE_SCRIPT_PATH = `/_astro/page.${createHash('sha256').update(pageScript).digest('base64url').slice(0, 8)}.js`

/** The parts of a page, in the order of `PAGE_PARTS`, each once, for `data-parts`. */
export function partsAttribute(parts: readonly PagePart[]): string {
    return PAGE_PARTS.filter((part) => parts.includes(part)).join(' ')
}

/** The module that gives the pages the address of the shared script (`virtual-modules.d.ts`). */
export const PAGE_SCRIPT_MODULE = 'virtual:page-script'

/**
 * The Astro integration of the shared script. The text of a function of the
 * page (`toString()`) depends on the compiler that loads its module, and the
 * configuration and the pages are not loaded by the same one: so the pages
 * take the address from the configuration (`PAGE_SCRIPT_MODULE`), whose text
 * is the file. The build writes the file before the other steps that read the
 * output (the checks, the page policy, the service worker), and the dev
 * server gives it.
 */
export function pageScriptFile(): AstroIntegration {
    const resolved = `\0${PAGE_SCRIPT_MODULE}`
    return {
        name: 'page-script',
        hooks: {
            'astro:config:setup': ({ updateConfig }) => {
                updateConfig({
                    vite: {
                        plugins: [
                            {
                                name: 'page-script',
                                resolveId: (id: string) =>
                                    id === PAGE_SCRIPT_MODULE ? resolved : undefined,
                                load: (id: string) =>
                                    id === resolved
                                        ? `export const PAGE_SCRIPT_PATH = ${JSON.stringify(PAGE_SCRIPT_PATH)}\n`
                                        : undefined
                            }
                        ]
                    }
                })
            },
            'astro:server:setup': ({ server }) => {
                server.middlewares.use((request, response, next) => {
                    if (request.url !== PAGE_SCRIPT_PATH) {
                        next()
                        return
                    }
                    response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
                    response.end(pageScript)
                })
            },
            'astro:build:done': async ({ dir }) => {
                const file = join(fileURLToPath(dir), ...PAGE_SCRIPT_PATH.slice(1).split('/'))
                await mkdir(dirname(file), { recursive: true })
                await writeFile(file, pageScript)
            }
        }
    }
}
