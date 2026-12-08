import type { APIRoute, GetStaticPaths } from 'astro'
import { publishedSite } from '../../../published-site.ts'

// The notes of one folder of the folder tree (issue 211), named by the number
// of the folder in the folder list (`folderNotesFile()`): the page loads it
// when the reader opens the folder. Only a folder with notes of its own has
// one; a name publishes nothing that the folder list does not.
export const getStaticPaths = (async () =>
    (await publishedSite()).folderTree().notes.map((one) => ({
        params: { file: String(one.file) },
        props: { text: one.text }
    }))) satisfies GetStaticPaths

export const GET: APIRoute<{ text: string }> = ({ props }) =>
    new Response(props.text, { headers: { 'content-type': 'application/json; charset=utf-8' } })
