// The random note (SRCH-05, issue 301, R219): the button of the home page, of
// the end of a note and of the menu of a phone, and the command of the
// palette. The build cuts the sorted canonical paths of the notes that it may
// open into files of the same size (`-/search/random/<number>.json`), and a
// page reads one of them, picked by chance, then picks a note of it. So each
// note has the same chance, a pick reads one small file, and the title index
// of the search holds nothing of it. The notes are the ones of
// `randomPaths()` of the published site: RANDOM_WORDS words or more, and never
// noindex. A canvas is never there.

/** The number of the files: more files make each pick smaller. */
export const RANDOM_FILES = 64

/** The fewest words of its own text that a note needs, so that a pick is worth reading. */
export const RANDOM_WORDS = 50

/** The paths of each file. With fewer notes than files, several files hold the same note. */
export function randomFilesOf(paths: readonly string[]): string[][] {
    const start = (file: number): number => Math.floor((file * paths.length) / RANDOM_FILES)
    return Array.from({ length: RANDOM_FILES }, (_none, file) =>
        paths.slice(start(file), Math.max(start(file) + 1, start(file + 1)))
    )
}

/**
 * The canonical path of a note picked by chance, never the page at `here`;
 * `undefined` when none could be picked. It uses nothing outside of its own
 * text: the shared script of the pages holds that text (`randomNoteScript()`).
 */
export async function randomNote(
    files: number,
    here: string,
    load: (path: string) => Promise<Response> = (path) => fetch(path),
    chance: () => number = Math.random
): Promise<string | undefined> {
    const first = Math.floor(chance() * files)
    for (let tries = 0; tries < 3; tries += 1) {
        try {
            // The second try reads the file at the other half: on a site with few notes, where
            // files next to each other hold the same note, it never holds the page of the first.
            const file = (first + tries * Math.ceil(files / 2)) % files
            const answer = await load(`/-/search/random/${String(file)}.json`)
            if (!answer.ok) continue
            const paths = ((await answer.json()) as string[]).filter(
                (path) => new URL(path, here).pathname !== new URL(here).pathname
            )
            const path = paths[Math.floor(chance() * paths.length)]
            if (path !== undefined) return path
        } catch {
            // No network, or a file that is no list: another file may do.
        }
    }
    return undefined
}

/**
 * The part `random` of the shared script: a click on a button opens a random
 * note. Each button keeps its place from the first paint, invisible until this
 * script runs, as the Appearance button (CLS, R57): before, it can do nothing.
 * The note opens as a link beside the button, so the menu of a phone leaves
 * its entry of the history as for a link of its own (R155,
 * `folders/drawer.ts`). A reader who closed the menu while the file loaded
 * stays on the page: the button has no box any more.
 */
export function randomNoteScript(): string {
    return `{
    const pick = ${randomNote.toString()}
    for (const button of document.querySelectorAll('[data-random-note]')) {
        let failure
        button.classList.remove('invisible')
        button.addEventListener('click', async () => {
            failure?.remove()
            const path = await pick(${String(RANDOM_FILES)}, location.href, (file) => fetch(file))
            failure?.remove()
            if (button.getClientRects().length === 0) return
            if (path === undefined) {
                failure = document.createElement('span')
                failure.setAttribute('role', 'alert')
                failure.className = 'px-3 text-sm text-muted'
                failure.textContent = 'No note could be picked. Try again.'
                button.after(failure)
                return
            }
            const link = document.createElement('a')
            link.href = path
            button.after(link)
            link.click()
            link.remove()
        })
    }
}`
}
