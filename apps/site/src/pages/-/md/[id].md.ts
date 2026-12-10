import type { APIRoute, GetStaticPaths } from 'astro'
import { readCleanedNote } from '../../../content-store.ts'
import { publishedSite } from '../../../published-site.ts'

// The Markdown of a published note (URL-10 of the spec): its cleaned note, as
// the content store holds it. The resolver leads `/-/md/<path>.md` to it.
// The Markdown form of a published canvas (issue 172, D17) is here too: the
// build makes it from the shown canvas, in the same step as its page.
export const getStaticPaths = (async () => [
    // A note whose properties cannot be read is offline: no Markdown (issue 224).
    ...(await publishedSite()).notes.map((note) => ({
        params: { id: note.id },
        props: { vaultPath: note.vaultPath, canvas: false }
    })),
    ...(await publishedSite()).canvases.map((canvas) => ({
        params: { id: canvas.id },
        props: { vaultPath: canvas.vaultPath, canvas: true }
    }))
]) satisfies GetStaticPaths

export const GET: APIRoute<{ vaultPath: string; canvas: boolean }> = async ({ props }) =>
    new Response(
        props.canvas
            ? await (await publishedSite()).canvasMarkdownOf(props.vaultPath)
            : await readCleanedNote(props.vaultPath),
        { headers: { 'content-type': 'text/markdown; charset=utf-8' } }
    )
