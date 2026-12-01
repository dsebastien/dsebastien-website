import { join } from 'node:path'

// The invented vault of the prototype of issue 82. Every note, file and
// canvas here is made up: nothing comes from a real vault. The canvases are
// JSON files (`data/*.json`) in the form of JSON Canvas 1.0, as Obsidian
// writes a `.canvas` file; they do not end in `.canvas`, because the check of
// private files lets a canvas exist only in the fixture vault.

const DATA = join(import.meta.dirname, 'data')

/** A note of a vault. */
export interface VaultNote {
    readonly path: string
    /** True when the author published it. */
    readonly published: boolean
    /** Its text. A published note with no text here is only the target of a link. */
    readonly text?: string
}

/** A file of a vault that is not a note. */
export interface VaultFile {
    readonly path: string
    readonly contentType: string
    bytes(): Promise<Uint8Array<ArrayBuffer>>
}

/** A canvas of a vault. */
export interface VaultCanvas {
    readonly path: string
    readonly published: boolean
    text(): Promise<string>
}

/** What the prototype shows: the notes, the files and the canvases of one vault. */
export interface Vault {
    readonly notes: readonly VaultNote[]
    readonly files: readonly VaultFile[]
    readonly canvases: readonly VaultCanvas[]
    /**
     * The site that has the pages of the notes, when it is not the prototype
     * itself: a link to a note leads there, and the prototype has the pages of
     * the canvases only.
     */
    readonly notesSite?: string
}

/** A text that only the note that is not published holds: the output must never show it. */
export const PRIVATE_TEXT = 'The fence costs 900 and nobody wants to pay'

/** The vault path of the note that is not published and that a card of the canvas points to. */
export const PRIVATE_PATH = '30 Private/Neighbour dispute.md'

export const NOTES: readonly VaultNote[] = [
    {
        path: '10 Garden/Compost basics.md',
        published: true,
        text: [
            '# Compost basics',
            '',
            'A heap needs **green** and **brown** matter, air and water.',
            '',
            '- Green: grass, peels',
            '- Brown: leaves, straw',
            '',
            'Turn it each month, then spread it under the [[Mulch]]. The numbers of the lab are in [[Soil test results]].',
            ''
        ].join('\n')
    },
    {
        path: '10 Garden/Mulch.md',
        published: true,
        text: '# Mulch\n\nA layer of straw of 5 cm keeps the soil wet and stops the weeds.\n'
    },
    {
        path: '10 Garden/Watering plan.md',
        published: true,
        text: [
            '# Watering plan',
            '',
            '## Spring',
            '',
            'Water one time a week.',
            '',
            '## Summer',
            '',
            'Water each evening, at the root.',
            '',
            '- North bed: 10 l',
            '- South bed: 6 l',
            '',
            '## Winter',
            '',
            'No water.',
            ''
        ].join('\n')
    },
    {
        path: '10 Garden/Garden journal.md',
        published: true,
        text: [
            '# Garden journal',
            '',
            'The plan of this year is a canvas. It shows the two beds, what feeds them and what is left to do.',
            '',
            '![[Garden plan.canvas]]',
            '',
            'The first frost came late. The heap is in [[Compost basics]], and the small board of the swap is [[Seed swap.canvas]].',
            ''
        ].join('\n')
    },
    {
        path: PRIVATE_PATH,
        published: false,
        text: `# Neighbour dispute\n\n## Fence costs\n\n${PRIVATE_TEXT}.\n`
    },
    {
        path: '30 Private/Soil test results.md',
        published: false,
        text: '# Soil test results\n\nThe numbers of the lab.\n'
    }
]

/** A PDF with one empty page, written by hand: no real document. */
const PDF = [
    '%PDF-1.4',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj',
    'trailer<</Root 1 0 R>>',
    '%%EOF',
    ''
].join('\n')

export const FILES: readonly VaultFile[] = [
    {
        path: '10 Garden/Attachments/Bed sketch.svg',
        contentType: 'image/svg+xml',
        bytes: () => Bun.file(join(DATA, 'bed-sketch.svg')).bytes()
    },
    {
        path: '10 Garden/Attachments/Seed list.pdf',
        contentType: 'application/pdf',
        bytes: () => Promise.resolve(new TextEncoder().encode(PDF))
    }
]

export const CANVASES: readonly VaultCanvas[] = [
    {
        path: '10 Garden/Garden plan.canvas',
        published: true,
        text: () => Bun.file(join(DATA, 'garden-plan.json')).text()
    },
    {
        path: '10 Garden/Seed swap.canvas',
        published: true,
        text: () => Bun.file(join(DATA, 'seed-swap.json')).text()
    }
]

/** The invented vault. */
export const INVENTED: Vault = { notes: NOTES, files: FILES, canvases: CANVASES }
