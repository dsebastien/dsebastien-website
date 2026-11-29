# The global graph at full size (issue 52, PROTO-09)

Measured on 2026-11-29 for issue 52, which also answers the prototype question of issue 27 (PROTO-09: is the global graph usable on a phone at full size), but for the check on a real phone.

## Setup

- The invented corpus of `bun run corpus` (seed 1): 20,735 notes, 153,927 edges between them (each wikilink to a note of the corpus, in either way, one time). Every note counts as published.
- The data file and the page of the site: `graph-data.ts` (the layout of `layout.ts`) and the graph page of `bun run build`, served by `scripts/graph-budget.ts` with the data file of the corpus.
- Chrome on the Windows machine of the author, headless, through `playwright-core`: a desktop of 1440 × 900, and a phone of the emulation (390 × 844, a scale of 3, touch, the processor 4 times slower). The data file comes from a local server: the time of the network is not in the numbers.
- The time to the first picture: from the start of the navigation to the end of the first drawing of the canvas (the mark `graph-first-picture` of `graph-page.ts`): the load of the page and its code, the read of the data file, its parse and the first drawing.

## Results

| Measure                                                               | Value                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------ |
| Data file, raw                                                        | 1,727,315 bytes                                              |
| Data file, Brotli (quality 11)                                        | 526,168 bytes (budget of R57: 600 KB)                        |
| Code of the graph page, Brotli (`page-budgets.spec.ts`, fixture site) | 8,808 bytes (budget of R57: 60 KB)                           |
| Layout and data at build time                                         | 8 s to 14 s (median of 3 runs on a busy machine: about 10 s) |
| First picture, desktop, median of 5                                   | 103 ms (94 to 230 ms)                                        |
| First picture, emulated phone, median of 5                            | 410 ms (398 to 453 ms)                                       |

The parts of the data file with Brotli: the edges 293 KB, the titles 149 KB, the places, types and folders of the nodes 83 KB, the rest under 1 KB. A first form with the canonical path of each node was 653 KB, above the budget: the paths were 160 KB. The page now makes the path of a node from its folder and its file name, which is its title for most notes (`graphPathOf()`, the twin of `canonicalPath()` of the resolver). A note whose file name is not its display title (a prefix or a suffix of its note type) writes its file name; the corpus has none, so the real vault will be a little larger. The edges are close to their entropy (about 1.9 bytes each): an order of the nodes along the layout (a Hilbert curve) did not make them smaller, as the links of the corpus are random.

A real corpus of 20,735 notes (a copy of the published notes, measured with the same script; no name of it is kept here): 120,592 edges, a data file of 1,925,077 bytes raw and 394,047 bytes with Brotli. The script gives each note its file name as its title, so the real file, with the display titles, can differ a little.

On a link of 10 Mbit/s, the 526 KB of the data file add about 0.4 s before the first picture.

## Reading

- On a desktop, the global graph of 20,000 notes opens, zooms, pans, filters and searches without a wait that a reader sees.
- On an emulated phone it draws in under half a second, and a pinch or a pan draws again at each frame. The view of a phone is the same graph as the desktop (no lighter view): the canvas fills the screen under the header, the controls are in a bar under it, a tap on a node shows its card.
- The layout adds about 10 s to a build of the full site. It runs once per build (`graph()` of `PublishedSite`).

## Phone check pending

The check on a real phone is the author's: open `/-/graph` on a phone at full size, pinch, pan, tap a node, search and filter, in portrait and landscape, and say whether the same view stays, a lighter view is needed, or the graph is for a desktop only.
