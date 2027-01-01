import type { AstroUserConfig } from 'astro'
import type { SitePart } from './part.ts'

// The addresses that a script of a page puts together from parts (prototype
// of issue 309): no literal of the built file holds them, so the source gets
// the prefix before the build of the browser files. Each text must be in its
// file exactly once: a change of the source stops the build of the part.

/** A plugin of Vite, as the configuration of Astro takes it. */
type VitePlugin = Extract<
    NonNullable<NonNullable<AstroUserConfig['vite']>['plugins']>[number],
    { name: string }
>

interface Change {
    readonly file: string
    readonly from: string
    readonly to: (prefix: string) => string
}

const CHANGES: readonly Change[] = [
    // The address of a note from its folder and its name.
    {
        file: 'graph/graph-format.ts',
        from: 'return `/${[',
        to: (prefix) => `return \`${prefix}/\${[`
    },
    // The vault folder of an address: the prefix is no folder.
    { file: 'folders/folder-format.ts', from: '.slice(1, -1)', to: () => '.slice(2, -1)' },
    { file: 'palette/site-paths.ts', from: `HOME = '/'`, to: (prefix) => `HOME = '${prefix}/'` },
    {
        file: 'palette/site-paths.ts',
        from: 'return `/-/md${notePath}.md`',
        to: (prefix) => `return \`/-/md\${notePath.slice(${String(prefix.length)})}.md\``
    },
    // The worker of the root has the whole host as its scope: the part starts none.
    {
        file: 'pwa/start.ts',
        from: `workers?.register(SERVICE_WORKER, { scope: '/' }).catch(() => 0)`,
        to: () => 'void workers'
    }
]

/** The plugin that changes those sources in the build of the browser files only. */
export function partClientPaths(part: SitePart): VitePlugin {
    return {
        name: 'part-client-paths',
        enforce: 'pre',
        transform(code, id) {
            if (this.environment.name !== 'client') return undefined
            const path = id.split('?')[0]?.replaceAll('\\', '/') ?? ''
            const changes = CHANGES.filter(({ file }) => path.endsWith(`/apps/site/src/${file}`))
            if (changes.length === 0) return undefined
            let next = code
            for (const { file, from, to } of changes) {
                if (next.split(from).length !== 2) {
                    throw new Error(`the part build finds "${from}" not exactly once in ${file}`)
                }
                next = next.replace(from, () => to(part.prefix))
            }
            return { code: next, map: null }
        }
    }
}
