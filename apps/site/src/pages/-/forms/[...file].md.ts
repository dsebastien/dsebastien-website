import type { APIRoute, GetStaticPaths } from 'astro'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { readPublication } from '../../../content-store.ts'
import { folderListsOf } from '../../../folder-lists.ts'
import { folderForm, homeForm, libraryForm, listForm } from '../../../page-forms.ts'
import { publishedSite } from '../../../published-site.ts'
import {
    FORMS_FOLDER,
    folderFormFile,
    HOME_FORM_FILE,
    LIBRARY_FORM_FILE,
    listFormFile
} from '../../../site-files.ts'

// The Markdown forms of the pages that are no note (issue 215, `src/page-forms.ts`):
// the home page, the library, each page of a list and the list of each
// folder. The resolver map names each file at the Markdown path of its page.

/** The parameter of a file of the folder: its name in the folder, without `.md`. */
function nameOf(file: string): string {
    return file.slice(`${FORMS_FOLDER}/`.length, -'.md'.length)
}

export const getStaticPaths = (async () => {
    const site = await publishedSite()
    const { notes, canvases } = await readPublication()
    const lists = [
        ...site.typeHubs,
        ...(site.otherNotes === undefined ? [] : [site.otherNotes]),
        ...site.tagLists,
        ...site.recentLists
    ]
    return [
        {
            params: { file: nameOf(HOME_FORM_FILE) },
            props: { text: () => homeForm(site, SITE_ORIGIN) }
        },
        {
            params: { file: nameOf(LIBRARY_FORM_FILE) },
            props: { text: () => libraryForm(site.library, SITE_ORIGIN) }
        },
        ...lists.flatMap((list) =>
            list.pages.map((page) => ({
                params: { file: nameOf(listFormFile(list, page.number)) },
                props: { text: () => listForm(list, page, SITE_ORIGIN) }
            }))
        ),
        ...folderListsOf(notes, canvases).map((folder) => ({
            params: { file: nameOf(folderFormFile(folder.path)) },
            props: { text: () => folderForm(folder, SITE_ORIGIN) }
        }))
    ]
}) satisfies GetStaticPaths

// Each text is made when its file is written, not all at once.
export const GET: APIRoute<{ text: () => string }> = ({ props }) =>
    new Response(props.text(), { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
