import { beforeEach, describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { RANDOM_FILES, randomFilesOf, randomNote, randomNoteScript } from './random-note.ts'

// The random note (SRCH-05, issue 301, R219): the build cuts the paths of the notes that it may
// open into files of the same size, and a page reads one of them, picked by chance.

const paths = (count: number): string[] =>
    Array.from({ length: count }, (_none, index) => `/Garden/Bed+${String(index)}`)

describe('the files of the random note', () => {
    test('hold each note one time, in files of the same size give or take one note', () => {
        const files = randomFilesOf(paths(1000))
        expect(files).toHaveLength(RANDOM_FILES)
        expect(files.flat()).toEqual(paths(1000))
        const sizes = files.map((file) => file.length)
        expect(Math.max(...sizes) - Math.min(...sizes)).toBe(1)
    })

    test('are never empty on a small site, and each note is in one of them', () => {
        const files = randomFilesOf(paths(5))
        expect(files).toHaveLength(RANDOM_FILES)
        expect(files.every((file) => file.length === 1)).toBe(true)
        expect(new Set(files.flat())).toEqual(new Set(paths(5)))
    })

    test('are empty on a site with no such note', () => {
        expect(randomFilesOf([]).flat()).toEqual([])
    })
})

/** A chance that gives these numbers in turn. */
function chances(...values: number[]): () => number {
    let index = 0
    return () => values[index++ % values.length] ?? 0
}

/** A host of these files, which records each request. */
function host(files: Readonly<Record<number, unknown>>): {
    asked: string[]
    load: (path: string) => Promise<Response>
} {
    const asked: string[] = []
    return {
        asked,
        load: (path) => {
            asked.push(path)
            const file = files[Number(/(\d+)\.json$/u.exec(path)?.[1])]
            return Promise.resolve(
                file === undefined ? new Response('', { status: 404 }) : Response.json(file)
            )
        }
    }
}

const HERE = 'https://notes.dsebastien.net/Garden/Rain+barrel'

describe('a random note', () => {
    test('is a note of one file, both picked by chance', async () => {
        const { asked, load } = host({ 2: ['/a', '/b', '/c', '/d'] })
        expect(await randomNote(4, HERE, load, chances(0.5, 0.99))).toBe('/d')
        expect(asked).toEqual(['/-/search/random/2.json'])
    })

    test('is never the page that the reader is on, in any form of its address', async () => {
        const { load } = host({ 0: ['/Garden/Caf%C3%A9', '/b'] })
        for (const here of ['/Garden/Caf%C3%A9?from=x#top', '/Garden/Café']) {
            expect(await randomNote(1, `https://notes.dsebastien.net${here}`, load, () => 0)).toBe(
                '/b'
            )
        }
    })

    test('comes from another file when the first one holds only the page of the reader', async () => {
        const { asked, load } = host({ 0: ['/Garden/Rain+barrel'], 1: ['/b'] })
        expect(await randomNote(2, HERE, load, chances(0))).toBe('/b')
        expect(asked).toHaveLength(2)
    })

    test('is found from every file of a site with two notes, whichever the reader is on', async () => {
        const notes = ['/Garden/Rain+barrel', '/b']
        const { load } = host(Object.fromEntries(randomFilesOf(notes).entries()))
        for (let file = 0; file < RANDOM_FILES; file += 1) {
            expect(
                await randomNote(RANDOM_FILES, HERE, load, chances(file / RANDOM_FILES, 0))
            ).toBe('/b')
        }
    })

    test('is none when no file can be read, and when they hold nothing', async () => {
        const gone = host({})
        expect(await randomNote(4, HERE, gone.load)).toBeUndefined()
        expect(gone.asked).toHaveLength(3)
        expect(await randomNote(1, HERE, host({ 0: [] }).load)).toBeUndefined()
        expect(await randomNote(1, HERE, host({ 0: { no: 'list' } }).load)).toBeUndefined()
        const offline = (): Promise<Response> => Promise.reject(new Error('no network'))
        expect(await randomNote(1, HERE, offline)).toBeUndefined()
    })
})

describe('the button of the random note', () => {
    let window: Window
    let clicked: string[]
    /** Runs the part of the shared script on the page, with this host. */
    function run(load: (path: string) => Promise<Response>): void {
        const { document, location } = window
        runInNewContext(randomNoteScript(), { document, location, fetch: load, URL })
    }
    const button = (): HTMLButtonElement => {
        const found = window.document.querySelector('[data-random-note]')
        if (found === null) throw new Error('no button')
        return found as unknown as HTMLButtonElement
    }
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

    beforeEach(() => {
        window = new Window({ url: HERE })
        window.document.body.innerHTML =
            '<div id="menu"><button type="button" data-random-note>Random note</button></div>'
        clicked = []
        // The folder drawer hears the click of a link in it and leaves its entry of the history
        // (R155), so the button opens its note as a link beside it.
        window.document.querySelector('#menu')?.addEventListener('click', (event) => {
            const link = (event.target as unknown as Element).closest('a')
            if (link === null) return
            event.preventDefault()
            clicked.push(link.getAttribute('href') ?? '')
        })
    })

    test('opens the note as a link beside it, which does not stay', async () => {
        run(() => Promise.resolve(Response.json(['/Garden/Compost'])))
        button().click()
        await settle()
        expect(clicked).toEqual(['/Garden/Compost'])
        expect(window.document.querySelectorAll('a')).toHaveLength(0)
    })

    test('says that no note could be picked, one time, and the next click takes the words away', async () => {
        let works = false
        run(() =>
            works
                ? Promise.resolve(Response.json(['/Garden/Compost']))
                : Promise.reject(new Error('no network'))
        )
        const alerts = (): string[] =>
            [...window.document.querySelectorAll('[role="alert"]')].map((one) => one.textContent)
        button().click()
        await settle()
        button().click()
        await settle()
        expect(alerts()).toEqual(['No note could be picked. Try again.'])
        expect(clicked).toEqual([])
        works = true
        button().click()
        await settle()
        expect(alerts()).toEqual([])
        expect(clicked).toEqual(['/Garden/Compost'])
    })

    test('opens nothing and says nothing when the menu closed while the file loaded', async () => {
        for (const answer of [Response.json(['/Garden/Compost']), Response.error()]) {
            const menu = window.document.querySelector('#menu')
            if (menu === null) throw new Error('no menu')
            menu.innerHTML = '<button type="button" data-random-note>Random note</button>'
            const file = Promise.withResolvers<Response>()
            run(() => file.promise)
            button().click()
            // A layout engine says whether the button has a box; the test says it.
            button().getClientRects = () => [] as unknown as DOMRectList
            file.resolve(answer)
            await settle()
            expect(clicked).toEqual([])
            expect(window.document.querySelector('[role="alert"]')).toBeNull()
        }
    })
})
