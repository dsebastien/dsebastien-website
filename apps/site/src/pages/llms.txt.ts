import type { APIRoute } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { hostOriginOfBuild } from '../build-environment.ts'
import { llmsText } from '../llms.ts'
import { mcpServerNotice } from '../mcp-discovery.ts'
import { publishedSite } from '../published-site.ts'

// The index of the site for agents (AGENT-04, issue 10, `src/llms.ts`). Its
// section on the MCP server names the one of the host of the build (issue 23).
export const GET: APIRoute = async () =>
    new Response(
        llmsText((await publishedSite()).llms, SITE_ORIGIN, mcpServerNotice(hostOriginOfBuild())),
        { headers: { 'content-type': 'text/plain; charset=utf-8' } }
    )
