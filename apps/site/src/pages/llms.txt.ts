import type { APIRoute } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { llmsText } from '../llms.ts'
import { publishedSite } from '../published-site.ts'

// The index of the site for agents (AGENT-04, issue 10, `src/llms.ts`).
export const GET: APIRoute = async () =>
    new Response(llmsText((await publishedSite()).llms, SITE_ORIGIN), {
        headers: { 'content-type': 'text/plain; charset=utf-8' }
    })
