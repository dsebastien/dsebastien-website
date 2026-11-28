import type { APIRoute, GetStaticPaths } from 'astro'
import { publishedSite } from '../../../../published-site.ts'
import { titleFilesOf } from '../../../../search/title-files.ts'

// A part of the title index of the search (SRCH-02, R63): the rows of the
// titles and the aliases with a word that starts with its key. Its file name
// is the key in hexadecimal and a hash of its bytes (issue 100, point 8), so
// it is plain ASCII on every system, and a new build never gives another
// part under the name that an open page of an older build reads.
export const getStaticPaths = (async () => {
    const site = await publishedSite()
    return [...titleFilesOf(site.titleIndex, site.noindexPaths).parts].map(([name, text]) => ({
        params: { part: name },
        props: { text }
    }))
}) satisfies GetStaticPaths

export const GET: APIRoute = ({ props }) =>
    new Response(String(props['text']), {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
