import type { APIRoute, GetStaticPaths } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { markdownFormOf } from '../../../header-block.ts'
import { partOfBuild } from '../../../part/part.ts'
import { publishedSite } from '../../../published-site.ts'

// The Markdown of a published note (URL-10 of the spec): its cleaned note, as
// the content store holds it but for the private properties (R217), with the
// header block of the site (AGENT-02, issue 274). The resolver leads `/-/md/<path>.md` to it, and its download
// form serves the same bytes. The Markdown form of a published canvas (issue
// 172, D17) is here too: the build makes it from the shown canvas, in the same
// step as its page; a canvas is own text and has no note type.

/** What the Markdown form of a note or a canvas needs. */
interface Props {
    readonly vaultPath: string
    readonly canvas: boolean
    /** The canonical path of its page. */
    readonly path: string
    /** The canonical name of its note type: none for a canvas and for a note with none. */
    readonly type: string | undefined
}

export const getStaticPaths = (async () => [
    // A note whose properties cannot be read is offline: no Markdown (issue 224).
    ...(await publishedSite()).notes.map((note) => ({
        params: { id: note.id },
        props: {
            vaultPath: note.vaultPath,
            canvas: false,
            path: note.path,
            type: note.noteType?.name
        } satisfies Props
    })),
    ...(await publishedSite()).canvases.map((canvas) => ({
        params: { id: canvas.id },
        props: {
            vaultPath: canvas.vaultPath,
            canvas: true,
            path: canvas.path,
            type: undefined
        } satisfies Props
    }))
]) satisfies GetStaticPaths

/** The Markdown form of a note or a canvas, with its header block. */
async function formOf(id: string, props: Props): Promise<string> {
    const site = await publishedSite()
    const url = new URL(`${partOfBuild()?.prefix ?? ''}${props.path}`, SITE_ORIGIN).href
    if (props.canvas) {
        const title = site.canvases.find((one) => one.vaultPath === props.vaultPath)?.title
        return markdownFormOf(
            await site.canvasMarkdownOf(props.vaultPath),
            { title: title ?? props.vaultPath, url, contentClass: 'own' },
            id
        )
    }
    return markdownFormOf(
        await site.cleanedNoteOf(props.vaultPath),
        {
            title: site.headerOf(props.vaultPath).heading,
            url,
            type: props.type,
            contentClass: site.contentClassOf(props.vaultPath)
        },
        id
    )
}

// When the guard keeps the block out, the form is the public text of the
// cleaned note as it is (R217), and the build warns with the id of the note
// (issue 274).
export const GET: APIRoute<Props, { id: string }> = async ({ params, props }) =>
    new Response(await formOf(params.id, props), {
        headers: { 'content-type': 'text/markdown; charset=utf-8' }
    })
