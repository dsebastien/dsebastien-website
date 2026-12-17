import { describe, expect, test } from 'bun:test'
import type { Vault } from '../publishing/ports.ts'
import { editorWrites, rereadFromDisk, saveUnsavedEditors } from './editor-writes.ts'
import type { EditorVault } from './editor-writes.ts'

// The writes of the tool into the notes, through the vault of Obsidian (issue
// 106). A fake vault of the logic and a fake vault of Obsidian, in memory.

interface Note {
    text: string
}

function logicVault(notes: Map<string, string>, writes: string[]): Vault {
    const vault: Vault = {
        list: () => Promise.resolve([]),
        listNames: () => Promise.resolve([]),
        read: (path) => Promise.resolve(notes.get(path)),
        readBytes: () => Promise.resolve(undefined),
        size: () => Promise.resolve(undefined),
        hasFolder: () => Promise.resolve(false),
        write(path, text, before) {
            if (notes.get(path) !== before) {
                return Promise.resolve(false)
            }
            writes.push(path)
            notes.set(path, text)
            return Promise.resolve(true)
        },
        forRun: () => vault
    }
    return vault
}

/**
 * A vault of Obsidian. `unsaved` holds the text of an open editor that the
 * author typed and that the editor did not save yet: a save writes it into
 * the note.
 */
function obsidian(
    files: Map<string, Note>,
    processed: string[],
    unsaved = new Map<string, string>()
): EditorVault<Note> {
    return {
        getFileByPath: (path) => files.get(path) ?? null,
        saveOpenEditors(file) {
            for (const [path, text] of unsaved) {
                if (files.get(path) === file) {
                    file.text = text
                    unsaved.delete(path)
                }
            }
            return Promise.resolve()
        },
        process(file, change) {
            const path = [...files].find(([, one]) => one === file)?.[0] ?? ''
            processed.push(path)
            file.text = change(file.text)
            return Promise.resolve(file.text)
        }
    }
}

describe('the writes of the tool through the vault of Obsidian', () => {
    test('a note that Obsidian knows is written through it, in the vault of a run too', async () => {
        const note: Note = { text: 'Before\n' }
        const processed: string[] = []
        const writes: string[] = []
        const vault = editorWrites(
            logicVault(new Map(), writes),
            obsidian(new Map([['A.md', note]]), processed)
        ).forRun()

        expect(await vault.write('A.md', 'After\n', 'Before\n')).toBe(true)

        expect(note.text).toBe('After\n')
        expect(processed).toEqual(['A.md'])
        expect(writes).toEqual([])
    })

    test('a note whose text in Obsidian is not the text that the tool read is not written', async () => {
        // The author typed in the editor after the tool read the note.
        const note: Note = { text: 'Before, and typed\n' }
        const vault = editorWrites(
            logicVault(new Map(), []),
            obsidian(new Map([['A.md', note]]), [])
        )

        expect(await vault.write('A.md', 'After\n', 'Before\n')).toBe(false)

        expect(note.text).toBe('Before, and typed\n')
    })

    test('the open editors of the note are saved first: unsaved typing stops the write', async () => {
        const note: Note = { text: 'Before\n' }
        const unsaved = new Map([['A.md', 'Before, and typed\n']])
        const vault = editorWrites(
            logicVault(new Map(), []),
            obsidian(new Map([['A.md', note]]), [], unsaved)
        )

        expect(await vault.write('A.md', 'After\n', 'Before\n')).toBe(false)

        expect(note.text).toBe('Before, and typed\n')
        expect(unsaved.size).toBe(0)
    })

    test('a note that Obsidian does not know is written by the vault of the logic', async () => {
        const notes = new Map([['B.md', 'Before\n']])
        const writes: string[] = []
        const vault = editorWrites(logicVault(notes, writes), obsidian(new Map(), []))

        expect(await vault.write('B.md', 'After\n', 'Before\n')).toBe(true)

        expect(writes).toEqual(['B.md'])
        expect(notes.get('B.md')).toBe('After\n')
    })
})

describe('the open editors that a write saves first', () => {
    interface FakeView {
        file: Note
        data: string
        typed: string
        saves: number
        getViewData(): string
        save(): Promise<void>
    }
    const view = (file: Note, data: string, typed: string): FakeView => ({
        file,
        data,
        typed,
        saves: 0,
        getViewData() {
            return this.typed
        },
        save() {
            this.saves += 1
            this.file.text = this.typed
            this.data = this.typed
            return Promise.resolve()
        }
    })

    test('only an editor of the note with unsaved text is saved: a clean one never writes its old buffer', async () => {
        const note: Note = { text: 'Newer, from another program\n' }
        const other: Note = { text: 'Other\n' }
        const clean = view(note, 'Older\n', 'Older\n')
        const typed = view(note, 'Older\n', 'Older, and typed\n')
        const elsewhere = view(other, 'Other\n', 'Other, typed\n')

        await saveUnsavedEditors([clean, typed, elsewhere], note)

        expect(clean.saves).toBe(0)
        expect(typed.saves).toBe(1)
        expect(elsewhere.saves).toBe(0)
        expect(note.text).toBe('Older, and typed\n')
    })
})

// Every wait of a run has an end (issue 151): an editor of Obsidian that
// never saves, or a write that never ends, stops the run with the name of the
// note.
describe('the time limit of the writes through Obsidian', () => {
    const never = (): Promise<never> => new Promise(() => undefined)

    test('an open editor that does not save within the limit stops the write', async () => {
        const files = new Map([['A.md', { text: 'old\n' }]])
        const editor: EditorVault<Note> = {
            ...obsidian(files, []),
            saveOpenEditors: never
        }
        const vault = editorWrites(logicVault(new Map(), []), editor, 30)

        const message = await vault.write('A.md', 'new\n', 'old\n').then(
            () => 'no error',
            (error: unknown) => (error instanceof Error ? error.message : String(error))
        )

        expect(message).toContain('"A.md"')
        expect(message).toContain('did not save')
    })

    test('a write that Obsidian does not start within the limit stops the run, and writes nothing', async () => {
        const files = new Map([['A.md', { text: 'old\n' }]])
        const editor: EditorVault<Note> = { ...obsidian(files, []), process: never }
        const vault = editorWrites(logicVault(new Map(), []), editor, 30)

        const message = await vault.write('A.md', 'new\n', 'old\n').then(
            () => 'no error',
            (error: unknown) => (error instanceof Error ? error.message : String(error))
        )

        expect(message).toContain('"A.md"')
        expect(message).toContain('was not written')
    })

    // The write of Obsidian waits in one queue with the writes of every plugin
    // (issue 272): a busy queue is not a lost write.
    test('a change that Obsidian runs after the limit writes nothing, and says so', async () => {
        const note: Note = { text: 'old\n' }
        let ran: Promise<string> | undefined
        const editor: EditorVault<Note> = {
            ...obsidian(new Map([['A.md', note]]), []),
            process(file, change) {
                ran = new Promise((resolve) => {
                    setTimeout(() => {
                        file.text = change(file.text)
                        resolve(file.text)
                    }, 60)
                })
                return ran
            }
        }
        const vault = editorWrites(logicVault(new Map(), []), editor, 30)

        const message = await vault.write('A.md', 'new\n', 'old\n').then(
            () => 'no error',
            (error: unknown) => (error instanceof Error ? error.message : String(error))
        )
        await ran

        expect(message).toContain('"A.md"')
        expect(message).toContain('was not written')
        expect(note.text).toBe('old\n')
    })

    test('a write that Obsidian started in time and ends after the first limit succeeds', async () => {
        const note: Note = { text: 'old\n' }
        const editor: EditorVault<Note> = {
            ...obsidian(new Map([['A.md', note]]), []),
            process(file, change) {
                file.text = change(file.text)
                return new Promise((resolve) => {
                    setTimeout(() => {
                        resolve(file.text)
                    }, 45)
                })
            }
        }
        const vault = editorWrites(logicVault(new Map(), []), editor, 30)

        expect(await vault.write('A.md', 'new\n', 'old\n')).toBe(true)
        expect(note.text).toBe('new\n')
    })

    test('a write that Obsidian started and that does not end succeeds when the disk has its text', async () => {
        const note: Note = { text: 'old\n' }
        const disk = new Map([['A.md', 'old\n']])
        const editor: EditorVault<Note> = {
            ...obsidian(new Map([['A.md', note]]), []),
            process(file, change) {
                file.text = change(file.text)
                disk.set('A.md', file.text)
                return never()
            }
        }
        const vault = editorWrites(logicVault(disk, []), editor, 30)

        expect(await vault.write('A.md', 'new\n', 'old\n')).toBe(true)
    })

    test('a change that Obsidian runs in time on a note that changed writes nothing, with no second wait', async () => {
        const note: Note = { text: 'edited\n' }
        const editor: EditorVault<Note> = {
            ...obsidian(new Map([['A.md', note]]), []),
            process(file, change) {
                file.text = change(file.text)
                return never()
            }
        }
        const vault = editorWrites(logicVault(new Map([['A.md', 'edited\n']]), []), editor, 30)

        expect(await vault.write('A.md', 'new\n', 'old\n')).toBe(false)
        expect(note.text).toBe('edited\n')
    })

    test('a write that Obsidian started and that does not reach the disk stops the run', async () => {
        const note: Note = { text: 'old\n' }
        const editor: EditorVault<Note> = {
            ...obsidian(new Map([['A.md', note]]), []),
            process(file, change) {
                file.text = change(file.text)
                return never()
            }
        }
        const vault = editorWrites(logicVault(new Map([['A.md', 'old\n']]), []), editor, 30)

        const message = await vault.write('A.md', 'new\n', 'old\n').then(
            () => 'no error',
            (error: unknown) => (error instanceof Error ? error.message : String(error))
        )

        expect(message).toContain('"A.md"')
        expect(message).toContain('did not end within')
    })
})

// A note whose change Obsidian missed is read again from the disk (issue 260)
// through the internal `reconcileFile` of its adapter. On a path gone from the
// disk, that call removes the file from the vault: it is never made then.
describe('the re-read of a note from the disk', () => {
    /** A fake adapter of Obsidian: the files on disk, and the paths that it reconciled. */
    function fakeObsidian(onDisk: Set<string>) {
        const reconciled: [string, string][] = []
        return {
            reconciled,
            face: {
                onDisk: (path: string) => onDisk.has(path),
                adapter: {
                    reconcileFile(normalized: string, path: string) {
                        reconciled.push([normalized, path])
                        return Promise.resolve()
                    }
                }
            }
        }
    }

    test('a note on disk is reconciled with its path', async () => {
        const { reconciled, face } = fakeObsidian(new Set(['Folder/A.md']))

        await rereadFromDisk('Folder/A.md', face)

        expect(reconciled).toEqual([['Folder/A.md', 'Folder/A.md']])
    })

    test('a note gone from the disk since the list is not reconciled: nothing leaves the vault', async () => {
        const onDisk = new Set(['Folder/A.md'])
        const { reconciled, face } = fakeObsidian(onDisk)
        // The list saw the note; it goes from the disk before the re-read.
        onDisk.delete('Folder/A.md')

        await rereadFromDisk('Folder/A.md', face)

        expect(reconciled).toEqual([])
    })

    test('without the internal call, the re-read fails and reconciles nothing', async () => {
        const error = await rereadFromDisk('Folder/A.md', {
            onDisk: () => true,
            adapter: {}
        }).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toBe('Obsidian has no reconcileFile')
    })
})
