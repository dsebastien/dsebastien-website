import type { APIRoute } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The folder list of the folder tree (issue 205, NAV-15, PERF-26; issue 211):
// the folders of the published notes with their counts, and no note. The
// page of the folder tree loads it when it runs, so no page holds it; its
// folder is one of the files that the pages load (`ASSET_FOLDERS`), not a
// page of the resolver map. The notes of each folder are in `[file].json.ts`.
export const GET: APIRoute = async () => {
    const site = await publishedSite()
    return new Response(site.folderTree().listText, {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
}
