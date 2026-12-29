import type { APIRoute } from 'astro'
import { hostOriginOfBuild } from '../../build-environment.ts'
import { serverCard } from '../../mcp-discovery.ts'

// The server card of the MCP server (issue 23, `src/mcp-discovery.ts`), which
// the hosts give at `/-/mcp/server-card` (`MCP_SERVER_CARD_PATH`).
export const GET: APIRoute = () =>
    new Response(`${JSON.stringify(serverCard(hostOriginOfBuild()), null, 4)}\n`, {
        headers: { 'content-type': 'application/mcp-server-card+json' }
    })
