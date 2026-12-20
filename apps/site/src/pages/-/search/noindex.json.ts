import type { APIRoute } from 'astro'
import { publishedSite } from '../../../published-site.ts'
import { noindexFileOf } from '../../../search/title-files.ts'

// The notes that search engines must not index (R85, R103), apart from the
// keys file: the random note of the command palette leaves them out (issue
// 122), and no search loads this file (issue 275).
export const GET: APIRoute = async () => {
    const site = await publishedSite()
    return new Response(noindexFileOf(site.noindexPaths), {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
}
