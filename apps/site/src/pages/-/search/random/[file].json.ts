import type { APIRoute, GetStaticPaths } from 'astro'
import { publishedSite } from '../../../../published-site.ts'
import { randomFilesOf } from '../../../../random-note.ts'

// A file of the random note (SRCH-05, R219, `random-note.ts`): the canonical
// paths of the notes of its slice. Its name is its number, the same in every
// build, so an open page of an older build still reads it.
export const getStaticPaths = (async () => {
    const site = await publishedSite()
    return randomFilesOf(site.randomPaths()).map((paths, file) => ({
        params: { file: String(file) },
        props: { paths }
    }))
}) satisfies GetStaticPaths

export const GET: APIRoute = ({ props }) =>
    new Response(JSON.stringify(props['paths']), {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
