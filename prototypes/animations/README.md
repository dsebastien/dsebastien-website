# Prototype: animations across the site and in the graphs (issue 153)

A throwaway prototype. It shows each candidate animation on the real pages of the preview host, one
switch per animation, so that the author keeps or drops each one on what he sees. Nothing here is
part of the build of the site.

## Run it

```sh
bun prototypes/animations/serve.ts
```

Then open <http://localhost:4153>. A phone on the same network opens `http://<address of this
machine>:4153` (the server listens on every interface; the firewall of Windows may ask once).

The round button at the right edge, half-way down, opens the panel: one switch per animation, **All
on**, **All off**, **First set** (the recommendation below), **Slower ×4** (every animation 4 times
slower, to judge it) and **Copy my choices** (a text list to paste back; on a phone, the address is
not secure, so the panel selects the text for a manual copy). The choices stay while you navigate
(local storage of the address). An entry that runs once per page (the first drawing of a graph) has
a **Replay** button.

## How it works

- `serve.ts` proxies `https://notes-preview.dsebastien.net` and adds one style sheet and one classic
  script to the head of each HTML page. It keeps the Content-Security-Policy of the site unchanged:
  the additions are files of the same address (`'self'`) and add nothing inline, so they also prove
  that the animations run under the real policy. It answers 404 for `/-/sw.js`, and the script
  stops the registration of the worker. The links of the site are relative, so navigation stays on
  the local address; a redirect is rewritten to it.
- The two graph scripts of the page (`graph.astro…js`, `LocalGraph.astro…js`) are replaced by a
  build of the graph code of this worktree (`graph/graph-entry.ts`, `graph/local-entry.ts`) in which
  `graph/view.ts` takes the place of `apps/site/src/graph/view.ts`. That copy differs only in the
  parts marked "Issue 153". The server builds the scripts at each request: a change shows at the
  next load.
- `animations.css`: every rule is behind `html[data-a~='<id>']` and inside
  `@media (prefers-reduced-motion: no-preference)`. The durations take the motion tokens of the
  theme (`--duration-quick`, `--duration-sweep`, `--ease-standard`), so Signal moves faster than
  Aurora, as its tokens say.
- `client.ts`: the panel, and the parts that need a script (moves between pages, theme and mode,
  results that arrive, late images).

## Reduced motion

With `prefers-reduced-motion: reduce`, nothing moves: the style sheet has no rule outside the media
block, the script skips the view transitions, and the graph view checks the media feature before
each animation. The panel says so in its status line. Checked in headless Chrome: the palette opens
with no animation, a move between pages runs no view transition. A plain cross-fade between pages
could stay for these readers (WCAG allows it); the prototype shows none.

## Budgets: the main finding

Measured on the preview host (Brotli quality 11, as `budgets.ts`):

- The CSS of a note page is **11,935 bytes of its 12,000**: 65 bytes are left. Every CSS entry below
  moves the CSS budget; the first set adds about 600 to 750 bytes. So the build of any CSS
  animation needs either a decision to raise the budget (R57) or bytes taken elsewhere.
- The script of a note page is about 7.6 KB of 10 KB (inline scripts and module entries).
- The first opening of the palette is at its limit of 10,000 bytes: `palette-open` and
  `palette-results` go in `palette.css` and `palette.ts` and need room there.
- The graph entries live in the graph scripts (the global graph page and the local graph, which
  loads when its block opens): no budget of a note page moves. All graph entries together add about
  2.1 KB with Brotli to the view (5.7 KB to 7.8 KB).
- No entry moves the layout. They animate `opacity`, `translate`, `scale`, `box-shadow`, a canvas or
  a view transition. `fold-height` animates a height, after a click, which CLS does not count.

The bytes in the table are the Brotli bytes that the rules or the code add to the file they would
live in, as a build would write them (without the switches of the prototype), measured or estimated
within about 30 percent.

## The entries

Browsers: "All" means every current browser. "VT cross-doc" = cross-document view transitions:
Chrome and Edge 126+, Safari 18.2+, not Firefox. "VT same-doc" = `document.startViewTransition`:
Chrome and Edge 111+, Safari 18+, Firefox 144+. A browser without the feature gets the site as
today: nothing is lost.

| Entry (id)                                       | Where to see it                                     | Kind                     | Bytes (Brotli)      | Browsers                      | Budget risk            | Verdict |
| ------------------------------------------------ | --------------------------------------------------- | ------------------------ | ------------------- | ----------------------------- | ---------------------- | ------- |
| Cross-fade between pages (`page-fade`)           | Any link; the header stays still                    | CSS                      | 105                 | VT cross-doc                  | Page CSS               | Keep    |
| Title becomes the note title (`title-morph`)     | Open a note from a list, then go back               | CSS and inline script    | 110 CSS, 350 script | VT cross-doc                  | Page CSS, page script  | Keep    |
| Direction of a move (`nav-direction`)            | Back and Forward of the browser                     | CSS and inline script    | 200 CSS, 120 script | VT cross-doc; Navigation API  | Page CSS               | Maybe   |
| Folding blocks rise in (`fold-fade`)             | Properties, outline, local graph (wide screen)      | CSS                      | 65                  | All                           | Page CSS               | Keep    |
| Folding blocks, smooth height (`fold-height`)    | Open and close Properties or the local graph        | CSS                      | 85                  | Chromium 131+                 | Page CSS               | Maybe   |
| Sheets of a phone drop in (`sheets`)             | Phone: the buttons of the title band of a note      | CSS                      | 75                  | All                           | Page CSS               | Keep    |
| Small panels pop (`popovers`)                    | Appearance, reader settings, graph filters, answers | CSS                      | 100                 | All                           | Page CSS               | Keep    |
| Palette opens and closes (`palette-open`)        | Ctrl+K or Search, then Escape                       | CSS                      | 155                 | All; the close: Chromium 117+ | Palette (at its limit) | Keep    |
| Palette: new results rise (`palette-results`)    | Type in the palette                                 | CSS and script           | 70 CSS, 150 script  | All                           | Palette (at its limit) | Maybe   |
| Search page: new results rise (`search-results`) | Type on /-/search                                   | CSS and script           | 70 CSS, 150 script  | All                           | Page CSS               | Keep    |
| Cards lift under a mouse (`cards-hover`)         | Mouse over the cards of the home page               | CSS                      | 55                  | All with a mouse              | Page CSS               | Maybe   |
| Press feedback (`press`)                         | Press a button, a chip, a card                      | CSS and a touch listener | 110 CSS, 30 script  | All                           | Page CSS               | Keep    |
| Theme and mode: reveal (`theme-reveal`)          | Mode or theme in the header (Appearance on a phone) | CSS and inline script    | 75 CSS, 450 script  | VT same-doc                   | Page CSS, page script  | Keep    |
| Theme and mode: cross-fade (`theme-fade`)        | Same; the reveal wins when both are on              | CSS and inline script    | 55 CSS, 350 script  | VT same-doc                   | Page CSS, page script  | Maybe   |
| Header shadow on scroll (`header-scroll`)        | Scroll any page from its top                        | CSS                      | 60                  | Chrome 115+, Safari 26+       | Page CSS               | Maybe   |
| Section and newsletter bars (`bars`)             | Scroll a long note (section bar on a phone)         | CSS                      | 60                  | All                           | Page CSS               | Maybe   |
| Late images fade in (`image-fade`)               | A note with pictures, below the first one           | CSS and script           | 35 CSS, 120 script  | All                           | Page CSS, page script  | Drop    |
| Graph: clusters grow in (`graph-intro`)          | Open /-/graph (Replay in the panel)                 | Script (canvas)          | 450                 | All                           | Graph script only      | Keep    |
| Local graph spreads out (`local-intro`)          | Open the local graph of a note                      | Script (canvas)          | 150                 | All                           | Graph script only      | Keep    |
| Graph: eased zoom and pan (`graph-ease`)         | Arrows, + and -, 0, Reset, a filter                 | Script (canvas)          | 350 with the engine | All                           | Graph script only      | Keep    |
| Graph: flight to an answer (`graph-fly`)         | Search a title on /-/graph and pick it              | Script (canvas)          | 200                 | All                           | Graph script only      | Keep    |
| Graph: light fades (`graph-highlight`)           | Hover or tap a node, focus an answer (both graphs)  | Script (canvas)          | 250                 | All                           | Graph script only      | Keep    |
| Graph: the card pops (`graph-card`)              | Tap or click a node (both graphs)                   | CSS                      | 50                  | All                           | Page CSS               | Keep    |
| Graph: filter cross-fade (`graph-filter`)        | Change a note type or a folder on /-/graph          | Script (canvas)          | 150                 | All                           | Graph script only      | Maybe   |
| Graph: labels fade in (`graph-labels`)           | Zoom in and out on a graph                          | Script (canvas)          | 150                 | All                           | Graph script only      | Keep    |
| Graph: glide on a turn (`graph-turn`)            | Phone: turn it on /-/graph                          | Script (canvas)          | 300                 | All                           | Graph script only      | Maybe   |

Durations: most are 120 to 320 ms (the tokens of the theme). The longer ones are the first drawing
of the global graph (the clusters start over 450 ms and each grows in 380 ms), the flight to an
answer (650 ms, out then in) and the turn of a phone (520 ms): each runs once, on a deliberate act.

Notes on the verdicts:

- `nav-direction`: a slide on every move is more motion than reading needs; on Back alone it may be
  worth it. It needs the Navigation API to know Back from Forward (Chromium; elsewhere every move
  counts as forward).
- `fold-height` and `fold-fade` are two ways to do the same: take one. The height moves the text
  below it in the rail.
- `theme-reveal` and `theme-fade`: take one. The reveal is the delight; the fade is quieter.
- `palette-results`: good, but the palette has no byte left.
- `cards-hover`: fits Aurora (cards with shadows) better than Signal.
- `image-fade`: the first picture of a note must never fade (it is the largest paint, LCP), so only
  late pictures do, where a fade hides nothing useful. Little gain for a script.
- `graph-filter`: a cross-fade of two pictures; with `graph-ease` on, the old picture fades while
  the camera moves, which can look doubled.

## Tried and dropped

- An animation on the close of a phone sheet: the sheet would go back into the column of the page
  during its fade and move the text (a layout shift). The open animates; the close stays instant.
- An animated copy button of a code block: the site has no copy button.
- More motion on the type badge: it already changes color under the pointer; a scale looked cheap.
- An eased wheel and pinch on the graphs: they must follow the hand; only keys and buttons ease.
- A morph of the whole card into the title band: too much movement; the title alone reads better.

## Recommended first set

`page-fade`, `title-morph`, `fold-fade`, `sheets`, `popovers`, `palette-open`, `search-results`,
`press`, `theme-reveal`, `graph-intro`, `local-intro`, `graph-ease`, `graph-fly`,
`graph-highlight`, `graph-card`, `graph-labels` (the **First set** button). It needs a decision on
the CSS budget of a note page (about 600 to 750 bytes more with Brotli) and room in the palette
budget for `palette-open`.

## Checked

Headless Chrome through the DevTools protocol, in real time, at 1600×1000 and 390×844 (device
metrics override, touch on): the proxy serves the home page, a note page and `/-/graph` with the
panel, the graph draws with the view of the prototype, no console error and no exception with every
entry on, the cross-document transition runs on a move (and not with reduced motion), the palette,
the search page, the sheets, the local graph, the reveal of the mode, the flight to an answer, a
filter and a turn of the phone run. Not checked: a real phone (iOS Safari, Android Chrome), Firefox
and Safari on a desktop, the feel of each animation by a human eye.
