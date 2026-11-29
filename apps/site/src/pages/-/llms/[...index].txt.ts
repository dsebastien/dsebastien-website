import type { APIRoute, GetStaticPaths } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { LLMS_FOLDER, llmsIndexText } from '../../../llms.ts'
import { publishedSite } from '../../../published-site.ts'

// One file per part of the index of a note type for agents (issue 10,
// `src/llms.ts`): `/-/llms/types/<name>.txt`, `/-/llms/other.txt`.
export const getStaticPaths = (async () =>
    (await publishedSite()).llms.indexes.map((index) => ({
        params: { index: index.path.slice(LLMS_FOLDER.length, -'.txt'.length) }
    }))) satisfies GetStaticPaths

export const GET: APIRoute = async ({ params }) => {
    const path = `${LLMS_FOLDER}${params['index'] ?? ''}.txt`
    const index = (await publishedSite()).llms.indexes.find((item) => item.path === path)
    if (index === undefined) {
        return new Response(null, { status: 404 })
    }
    return new Response(llmsIndexText(index, SITE_ORIGIN), {
        headers: { 'content-type': 'text/plain; charset=utf-8' }
    })
}
