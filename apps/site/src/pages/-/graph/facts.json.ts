import type { APIRoute } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The facts of the graph (issue 23): the tags, the days and the ways of the
// links that the MCP server of the site needs with the graph data file. No page
// loads this file.
export const GET: APIRoute = async () => {
    const site = await publishedSite()
    return new Response(site.graphFacts(), {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
}
