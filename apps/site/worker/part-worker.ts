import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { createWorker, type Environment, type RequestContext, type StaticFiles } from './worker.ts'

// The Worker of a part of the site under a prefix (prototype of issue 309): it
// takes the prefix away from a request, asks the Worker of the site, and puts
// the prefix into the addresses of the headers of the answer. The resolver, the
// resolver map and the handler know nothing of the prefix. The static files of
// the part are in a folder named by the prefix, because the host looks for the
// whole path of a request.

/** The prefix of this Worker. */
const PREFIX = '/fr'

/** The addresses that the site at the root serves for every part. */
const SHARED = /^\/(?:-\/attachments\/|-\/mcp\b|-\/csp-report\b|\.well-known\/)/u

/** An address of the site with the prefix; an address of the root or of another site stays. */
function withPrefix(address: string): string {
    return address.startsWith('/') && !address.startsWith('//') && !SHARED.test(address)
        ? `${PREFIX}${address}`
        : address
}

/** The value of a `Link` header with the prefix in the addresses of the site. */
function linkWithPrefix(value: string): string {
    return value.replace(/<([^>]*)>/gu, (_all, address: string) =>
        address.startsWith(`${SITE_ORIGIN}/`)
            ? `<${SITE_ORIGIN}${withPrefix(address.slice(SITE_ORIGIN.length))}>`
            : `<${withPrefix(address)}>`
    )
}

/** The static files of the part, in the folder of its prefix. */
function partFiles(files: StaticFiles): StaticFiles {
    return {
        fetch: (request) => {
            const { origin, pathname } = new URL(request.url)
            return files.fetch(new Request(`${origin}${PREFIX}${pathname}`))
        }
    }
}

/** A Worker of the part, one per isolate of the host. */
export function createPartWorker(inner = createWorker()): {
    fetch(request: Request, env: Environment, context?: RequestContext): Promise<Response>
} {
    return {
        async fetch(request, env, context) {
            const url = new URL(request.url)
            if (url.pathname === PREFIX) {
                return new Response(null, {
                    status: 301,
                    headers: {
                        location: `${PREFIX}/${url.search}`,
                        ...(env.NOINDEX === 'true' ? { 'x-robots-tag': 'noindex' } : {})
                    }
                })
            }
            if (!url.pathname.startsWith(`${PREFIX}/`)) {
                // The routes of the host send nothing else here.
                return new Response('Not found\n', { status: 404 })
            }
            const path = url.pathname.slice(PREFIX.length)
            const response = await inner.fetch(
                new Request(`${url.origin}${path}${url.search}`, request),
                { ...env, ASSETS: partFiles(env.ASSETS) },
                context
            )
            const location = response.headers.get('location')
            const link = response.headers.get('link')
            if (location === null && link === null) return response
            const marked = new Response(response.body, response)
            if (location !== null) marked.headers.set('location', withPrefix(location))
            if (link !== null) marked.headers.set('link', linkWithPrefix(link))
            return marked
        }
    }
}

export default createPartWorker()
