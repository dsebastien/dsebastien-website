import type { APIRoute } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The data file of the global graph (issue 52, GRAPH-01, R115): the published
// notes, their places from the layout of the build and the edges of the link
// index. The graph page loads it; its folder is one of the files that the
// pages load (`ASSET_FOLDERS`), not a page of the resolver map.
export const GET: APIRoute = async () => {
    const site = await publishedSite()
    return new Response(site.graph().text, {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
}
