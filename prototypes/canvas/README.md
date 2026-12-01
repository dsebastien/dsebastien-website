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
```

Open `http://localhost:4182`. The header has the pages and the four looks (two themes, two modes). Query parameters: `design` (`aurora`, `signal`), `mode` (`dark`, `light`), `script=off` (the page with no script) and `view` (`board`, `list`).

## The parts

- `canvas.ts`: the reader of a canvas (an allow list of kinds and keys) and the filter that turns a file card whose file must not show into a card with its box only (`shownCanvas()`).
- `layout.ts`: the frame of the picture and the reading order. `edges.ts`: the line of an edge, as Obsidian draws it.
- `render.ts`: the fragment of a page: the board (one SVG, with the cards as HTML at their places) and the list. No script, no `style` attribute.
- `site.ts`: the path from the invented vault to the pages, with the real Markdown processor and the real page step of the site.
- `canvas.css`: the component classes, on the tokens of the site.
- `client/`: the script that shows the buttons, and the zoom and the pan that load at the first press.
- `serve.ts`, `shoot.ts`: the server and the screenshots.
