# Prototype: Canvas files on the site (issue 82)

A throwaway prototype. It shows a canvas of Obsidian (JSON Canvas 1.0) as a page of the site and as an embed in a note, on an invented vault, so that the author can decide on what he sees. Nothing here goes into the site as it is. The adopt check, the design and the open decisions are in `documentation/research/2026-12-01-canvas-files.md`.

Every note, file and canvas here is invented (`vault.ts`, `data/`). The canvases are JSON files that do not end in `.canvas`: the check of private files lets a canvas exist only in the fixture vault.

## How to run

```sh
# The pages, on port 4182 of every address (a phone on the same network can open them).
bun prototypes/canvas/serve.ts

# The tests of the prototype.
bun test --isolate prototypes/canvas

# Optional: the screenshots (Chrome through the DevTools protocol, the server must run).
bun prototypes/canvas/shoot.ts

# Optional: the wheel, the drag, the keys and the touches, sent as real events to Chrome.
bun prototypes/canvas/check-gestures.ts

# Optional: the pictures of a canvas (copy and download, PNG and SVG), with real clicks.
bun prototypes/canvas/check-export.ts
```

Open `http://localhost:4182`. The header has the pages and the four looks (two themes, two modes). Query parameters: `design` (`aurora`, `signal`), `mode` (`dark`, `light`), `script=off` (the page with no script), `view` (`board`, `list`) and `embed=1` (a canvas as an embed in the text of an invented note).

On the page of a canvas the wheel zooms and a drag moves the board; in a note the wheel zooms after a click on the board, or with the control key. Two fingers move and zoom, one finger scrolls the page. The last button of the bar copies or downloads the whole canvas as a PNG or as an SVG.

## A second vault, outside git

To judge the prototype on real canvases, copy the canvases of one folder of a vault, and what their cards may show, into `.content/real/` (ignored by git):

```sh
bun prototypes/canvas/import.ts <vault> <folder of the canvases, in the vault> <copy of the content store> <site of the notes>
bun prototypes/canvas/shoot.ts --extra
```

The script only reads the vault and the content store. A card of a note that the manifest of the store has as published shows the start of its cleaned note; every other card of a note shows as a note that is not published. A link to a published note leads to the site of the notes (its address, with no slash at the end). When the folder exists, the header of the server lists these canvases. Remove the folder to go back to the invented vault alone.

## The parts

- `canvas.ts`: the reader of a canvas (an allow list of kinds and keys) and the filter that turns a file card whose file must not show into a card with its box only (`shownCanvas()`).
- `layout.ts`: the frame of the picture and the reading order. `edges.ts`: the line of an edge, as Obsidian draws it.
- `render.ts`: the fragment of a page: the board (one SVG, with the cards as HTML at their places) and the list. No script, no `style` attribute.
- `site.ts`: the path from a vault to the pages, with the real Markdown processor and the real page step of the site. `excerpt.ts`: the start of a note for its card.
- `extra.ts`, `import.ts`: the second vault, outside git.
- `canvas.css`: the component classes, on the tokens of the site.
- `client/`: the script of the page (`loader.ts`), the zoom and the pan that load at the first use of a board (`pan-zoom.ts`), and their rules as plain functions (`view.ts`); the pictures of a canvas (`export.ts`, with its rules in `export-rules.ts`), which load when their menu opens.
- `serve.ts`, `shoot.ts`, `check-gestures.ts`, `check-export.ts`: the server, the screenshots, and the checks of the gestures and of the pictures with real events.
