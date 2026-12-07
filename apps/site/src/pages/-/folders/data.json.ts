import type { APIRoute } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The data file of the folder tree (issue 205, NAV-15, PERF-26): the folders
// of the published notes, with their notes. The page of the folder tree loads
// it when it runs, so no page holds it; its folder is one of the files that
// the pages load (`ASSET_FOLDERS`), not a page of the resolver map.
export const GET: APIRoute = async () => {
    const site = await publishedSite()
    return new Response(site.folderTree().text, {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
}
