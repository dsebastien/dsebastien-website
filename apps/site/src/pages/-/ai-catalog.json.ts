import type { APIRoute } from 'astro'
import { hostOriginOfBuild } from '../../build-environment.ts'
import { aiCatalog } from '../../mcp-discovery.ts'

// The AI Catalog of the site (issue 23, `src/mcp-discovery.ts`), which the
// hosts give at `/.well-known/ai-catalog.json` (`AI_CATALOG_PATH`).
export const GET: APIRoute = () =>
    new Response(`${JSON.stringify(aiCatalog(hostOriginOfBuild()), null, 4)}\n`, {
        headers: { 'content-type': 'application/json' }
    })
