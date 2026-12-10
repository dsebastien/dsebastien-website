import type { APIRoute } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { homeForm } from '../../page-forms.ts'
import { publishedSite } from '../../published-site.ts'

// The Markdown form of the home page (issue 215, `src/page-forms.ts`): the one
// generated page with a Markdown form. The resolver map names this file at
// `/-/md/-/index.md`, and the home page gives it to a request that prefers
// Markdown.
export const GET: APIRoute = async () =>
    new Response(homeForm(await publishedSite(), SITE_ORIGIN), {
        headers: { 'content-type': 'text/markdown; charset=utf-8' }
    })
