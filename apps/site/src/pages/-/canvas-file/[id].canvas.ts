import type { APIRoute, GetStaticPaths } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The file of a published canvas to download (issue 189): JSON Canvas 1.0,
// made from the shown canvas in the same step as its page, so it holds
// nothing that the page does not show and no withheld card. The resolver
// leads `/-/canvas-file/<path>.canvas` to it, as a file to save.
export const getStaticPaths = (async () =>
    (await publishedSite()).canvases.map((canvas) => ({
        params: { id: canvas.id },
        props: { vaultPath: canvas.vaultPath }
    }))) satisfies GetStaticPaths

export const GET: APIRoute<{ vaultPath: string }> = async ({ props }) =>
    new Response(await (await publishedSite()).canvasFileOf(props.vaultPath), {
        headers: { 'content-type': 'application/json; charset=utf-8' }
    })
