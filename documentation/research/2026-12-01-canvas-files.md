# Canvas files on the site (issue 82)

Run on 2026-12-01 for the first part of issue 82 (decision R50: Canvas files are required, after the switch). Three questions: can the site adopt `@quartz-community/canvas-page`, what is the path of a canvas from the vault to a page, and does a static canvas work on the rules of this site?

**Answer: write our own, and take two small parts of the Quartz plugin.** The plugin reads a vault folder, writes the path of every note of a canvas into the page, and its output cannot pass the Content Security Policy of the site. A prototype on invented data (`prototypes/canvas/`) shows that a canvas can be a static fragment with no script and no `style` attribute, in both themes and both modes, with a list form for a phone. The publishing side is not built: it changes what leaves the vault, and its points are decisions of the author (section 3).

Nothing here is decided. Each open point is a numbered question (D1 to D29), with the recommendation first. D22 to D27 come from a second run on 15 canvases of the author (section 3.8), D28 from his first try of the prototype, and D29 from his ask for a picture of a canvas.

## 1. JSON Canvas 1.0: what the site must support

The specification (version 1.0, 2024-03-11) is one page. A canvas is a JSON object with two optional lists, `nodes` and `edges`.

| Part                                                              | In the file                                                                                      | The site                                                                                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every node                                                        | `id`, `type`, `x`, `y`, `width`, `height` (whole numbers, in pixels), `color`                    | Must. The places make the layout. The order of the list is the order of the layers (the first node is the lowest)                                     |
| Text node                                                         | `text`: Markdown                                                                                 | Must: the conversion of a note (D12)                                                                                                                  |
| File node                                                         | `file`: a vault path; `subpath`: a heading or a block, starts with `#`                           | Must: a note, an image, another file (D7, D8). This is the part that holds vault paths, also of private notes                                         |
| Link node                                                         | `url`                                                                                            | Must, as a link (D9)                                                                                                                                  |
| Group node                                                        | `label`, `background` (a vault path of an image), `backgroundStyle` (`cover`, `ratio`, `repeat`) | Must: the frame and the label. The image behind a group: later (D10); it is a vault path too                                                          |
| Edge                                                              | `id`, `fromNode`, `toNode`, `fromSide`, `toSide` (`top`, `right`, `bottom`, `left`)              | Must. An end with no side takes the side that faces the other node                                                                                    |
| Ends of an edge                                                   | `fromEnd` (default `none`), `toEnd` (default `arrow`)                                            | Must                                                                                                                                                  |
| Label and color of an edge                                        | `label`, `color`                                                                                 | Must                                                                                                                                                  |
| Colors                                                            | A preset `"1"` to `"6"` (red, orange, yellow, green, cyan, purple), or `#RRGGBB`                 | Must. The specification leaves the values of the presets to the application: six tokens of the site. A hexadecimal color is an attribute of SVG (D11) |
| Anything else (a key or a node kind of a plugin, a later version) | Not in 1.0                                                                                       | Dropped by the reader: an allow list of kinds and keys, so nothing unknown leaves the vault (D4)                                                      |

## 2. Adopt check of `@quartz-community/canvas-page`

On the terms of issue 26: the build reads the content store only, links go through the one resolver (ADR 0005), and the page works with no JavaScript first. Read: the npm package 1.1.7 (published on 2026-11-27) and its repository at commit `c2af1f1`.

| Point                  | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What it does           | A page type of Quartz v5: every `.canvas` file becomes a page. Text nodes go through the Markdown plugins of the Quartz site, file nodes show the page that they name (also one heading or block), link nodes are frames, groups are boxes with a label, edges are SVG paths with labels, arrows and colors. Zoom, pan, pinch and full screen. The image behind a group is not drawn, though the README says "the full JSON Canvas 1.0 spec" |
| License                | MIT, Copyright (c) 2026 Quartz Community                                                                                                                                                                                                                                                                                                                                                                                                     |
| Size                   | 432 KB packed, 2.07 MB unpacked: `dist/index.js` is 426 KB (it bundles micromark, the hast tools and the Quartz utilities). The source is 2,700 lines: the body component 646, the embeds 470, the page script 408, the style sheet 558, the page type 231, the edge geometry 98                                                                                                                                                             |
| Dependencies           | `@quartz-community/types`, `@quartz-community/utils` (632 KB unpacked); peers: `preact` (required) and `@jackyzha0/quartz` 5; Node 22                                                                                                                                                                                                                                                                                                        |
| How it reads           | `readFileSync` of every file that ends in `.canvas` in the content folder of Quartz (`ctx.allFiles`), then the HTML tree of every page of the site (`props.allFiles`) for the file nodes. There is no selection, no guard and no content store                                                                                                                                                                                               |
| How it links           | The slugs of Quartz (`slugifyFilePath`, `transformLink` with the shortest path, `resolveRelative`). A file node always writes a link with the slug and the file name of its note, also when no page exists for it: the path of a private note reaches the page (against business rule 5 and R45)                                                                                                                                             |
| With no JavaScript     | The nodes and the edges are in the HTML, but the box of the canvas has `overflow: hidden` and `touch-action: none`, and the script computes the view that fits (`centerViewport`). Without it, the page shows the top left part of the canvas at full size and cannot scroll                                                                                                                                                                 |
| The policy of the site | Every node has a `style` attribute for its place and its color: the build of this site stops on one (`inlineCodeOf()` of `page-policy.ts`). A link node is an `iframe` of any address with `allow-scripts allow-same-origin`: `frame-src` of the site allows the video player only                                                                                                                                                           |
| Budgets of R57         | Small: the style sheet is 11.5 KB (1.9 KB with Brotli) and the script 5.7 KB (1.8 KB with Brotli). The script comes with the page, not at the first use. The cost against the budgets is not the problem                                                                                                                                                                                                                                     |

**Verdict: write our own, and adapt two parts.**

1. It reads the vault folder and the pages of Quartz, and it always writes the path and the name of the note of a file node. The rule of this project (a card of a note that is not published shows nothing of it) would replace its core, not configure it.
2. Its output cannot pass the Content Security Policy of the site (a `style` attribute on every node, a frame for every link node), and it needs its script to show a canvas whole.
3. It is a Preact component for the build context of Quartz v5. Astro cannot call it. What can be reused is about 100 lines.

The two parts worth taking: the rule of the line of an edge as Obsidian draws it (`src/components/edgePath.ts`: a stub of 7 px out of each side, control points at half the distance kept from 70 to 150 px, the side that faces the other node for an end with no side), with the numbers that its tests recorded on Obsidian 1.15.1; and its list of what a file node with a `subpath` must find. The prototype wrote the rule again and names the source in `edges.ts`. A copy of the file would need the MIT notice.

## 3. The design, and the open decisions

The path: the author selects a canvas in the tool; the tool reads it, takes out what must not leave the vault and writes a cleaned canvas and a manifest entry into the content store; the build reads the cleaned canvas, filters it again on the state of the build, and makes one shown canvas; the page, the embed, the Markdown form and the search text all come from that shown canvas.

Two facts of today frame the decisions:

- By R45 a `.canvas` file that a published note links to is an attachment: the tool uploads its bytes as they are, and the site gives them at `/-/attachments/<key>/<name>.canvas`. Those bytes hold the vault path of every note on the canvas and the text of every text card. The assistant named this risk in R45. The fixture vault has the case (`50 Field guide/Bed layout.canvas`, the form `embed-canvas`).
- The site refuses every `style` attribute and allows at most 32 distinct inline styles for all pages. So a card cannot be placed with CSS written in the page.

### 3.1 Selection and publication (a)

**D1. How does a canvas get published?** Recommended: as a note is. The author selects the canvas in the tool (business rule 2), and a `.canvas` file is no longer an attachment: a link or an embed of a canvas that is not published shows as plain text (business rule 5). This changes R45 for one kind of file and closes the leak above. Other options: (2) keep R45, a canvas follows the notes that link to it and is cleaned on the way (no new selection, but the author never sees a canvas in a plan, and a canvas has text of its own); (3) both ways.

**D2. What stands for `publish_ignore` on a file with no properties?** Recommended: a list of ignored vault paths in `configuration.json` of the content store, beside `denyList`, edited through the same flow as the guards (`edits.json`), read to fail closed, and moved by the rename journal. The deny list of folders applies to a canvas as it is. Other options: (2) the deny list alone, no guard per file; (3) a key at the top of the canvas file: not recommended, because it is not verified that Obsidian keeps a key that it does not know when it saves the canvas; (4) a guard on the name of the file.

**D3. What is written into the content store?** Recommended: the cleaned canvas at `canvases/<vault path>`, and a manifest entry of the same form as the entry of a note (`path` ends in `.canvas`; `links` and `attachments` of its cards and of its text cards; no `aliases`, no `noteType`). One manifest keeps the renames, the unpublish, the takedown, the forced removal and the seal as they are. The strict reader of the manifest refuses a `path` that does not end in `.md` today: the change is forward only, as R82 was, so the site and the worker must be live before a tool writes such an entry. Other option: a second manifest for canvases.

**D4. What does the cleaning remove?** Recommended: the cleaned canvas is data in the canonical form, written from an allow list: the four kinds of node, their keys of section 1, and the edges. A node kind or a key that the tool does not know is left out (a plugin of Obsidian can add nodes that hold paths). Then:

1. A file card whose file is under a guard, is not a published note after this plan, is missing, or is a file that cannot be an attachment (rules 2 and 3 of "The attachments of a note") becomes a withheld card: its `id`, its box and its color, and nothing else. No `file`, no `subpath`.
2. The image behind a group follows the same rule.
3. A text card keeps its text, character for character, as a cleaned note does. Its links are resolved into `links` and `attachments` of the entry by the rules of a note.
4. Edges stay, also the ones of a withheld card: an edge and its label are text of the canvas itself.

A canvas that is not JSON, or not an object with lists, is held with a message; it never stops a run for other notes. The prototype has this reader and this filter (`canvas.ts`: `readCanvas()`, `shownCanvas()`).

**D5. Where does the filter run: in the tool, in the build, or both?** Recommended: both, with one rule.

- In the tool, because the content store is the first place outside the vault: a card is not a link that the author wrote in a text that he chose to publish, and a canvas made for thinking often holds private notes. The path of a note that is not published then never reaches the store. This differs from `links` of a note, which keeps the path of a target that is not published (rule 4 of "The list `links`"). The price: the cleaned canvas depends on the state of other notes, so a canvas is a technical update when a note on one of its cards is published, unpublished or comes under a guard. The tool computes it at each scan, as it does for `links`.
- In the build, because an unpublish and a takedown do not write the canvas again: the build shows a file card only when the manifest of this build has its note as published (or its attachment), else a withheld card.

Other options: (2) the build only, as for `links` today: simpler, no technical update, but the store holds the paths of notes that the author did not select, and one mistake of the build shows them; (3) the tool only: not enough after a takedown.

**D6. What does a withheld card show?** Recommended: a box at its place with a dashed line and the text "A note that is not published", and nothing of the note. Its edges stay. Other options: (2) leave the card and its edges out (the board has a hole, and the reader does not know that something is missing); (3) show the file name as plain text, as a wikilink does (the issue says no path). One point to confirm with this: a text card that holds `[[A note that is not published]]` shows the link text as plain text, as a note does today.

### 3.2 Cards (b)

**D7. What does a file card of a published note show?** Recommended: the name of the note as a link to its page, then the start of the note, cut by the build to what a card can hold (a limit of characters that follows the size of the card, and stops at the end of a block), or the heading or the block of its `subpath`. Other options: (2) the whole note with a scroll inside the card, as Obsidian (the HTML of a canvas with many cards grows past the budget, and a scroll inside the board is a risk in Safari); (3) the title and the description only, as a note card (CARD-03). The prototype does it (`excerpt.ts`): at least 500 characters, more for a large card.

**D8. Images and other files.** Recommended: the rules of an embed in a note. An image is an image with its variants (issue 87), a video or a sound gets the player of the browser, every other file is a link with its kind ("PDF file"). A file card of another canvas is a link to its page: a board never holds a board. A base is a link until issue 83.

**D9. Link cards: a frame or a plain link?** Recommended: a plain link, as the link card of issue 86 (the host, the address, and the stored preview image when the build has one). A frame of any site breaks `frame-src`, loads the scripts of another party in the page and costs requests. Other option: a frame after a click for the hosts of the video card only (CARD-09).

**D10. The image behind a group.** Recommended: later, in its own ticket: an attachment of the canvas, drawn as an SVG image (`cover` and `ratio`; `repeat` as a pattern). The first version draws the frame and the label and drops the image.

### 3.3 The static layout, the reading order, the zoom (c)

**D11. Which static form?** Recommended: both, from one render.

1. The board: one SVG whose `viewBox` is the frame of the canvas. A group is a rectangle, an edge is a path with a triangle for its arrow (no marker, no id), and a card is HTML in a `foreignObject` at the place of its node. Every place is an attribute of SVG, so no `style` attribute is needed, and the text of a card is real text: links work, it can be selected and read aloud.
2. The list: the same cards in the reading order, each as high as its text, with one sentence per edge ("Leads to Compost basics (feeds)") and a link to the other card. It is the form of a phone and of a card whose text is longer than its box.

CSS shows one of them: the list below the medium breakpoint, the board from it, and a switch of radio buttons lets the reader choose (no script). The form that is not shown is `display: none`, so a screen reader meets one. Other options: (2) the board alone, which scrolls both ways on a phone; (3) an SVG picture with no HTML (boxes and titles) and the list; (4) HTML cards with absolute places: needs a `style` attribute, or one CSS file per canvas, which is a fourth request before the page shows.

The risk of the recommendation: WebKit has old errors for HTML inside a `foreignObject` (content with `position`, `transform` or `opacity` is drawn at a wrong place). Not verified here: the slice must run the board in WebKit in the UI tests, and keep the content of a card free of those properties, or give WebKit the list.

**D12. The reading order.** Recommended: by the places. From the top to the bottom, and in a row from the left to the right; a group comes with the nodes inside it; a node is in the smallest group that holds its middle (JSON Canvas does not say which nodes a group holds). The cards have this order in the board too, so the keyboard and a screen reader follow it, with one exception: where two cards overlap, the lower one of the file is drawn first (D26). Other options: (2) the order of the file (the order of the layers); (3) along the edges, from the cards that no edge leads to. Text cards are Markdown through the same conversion as a note (point 3 of the issue): each text card and each file card is, for the page step, a small note of its own, so links and embeds go through the one resolver. The prototype does it with `markdownProcessor()` and `SitePages`, unchanged.

**D13. The size of the static board.** Recommended: the whole canvas, as wide as its box and never larger than its own size, at every size of canvas; an embed the same in its column. The first version of this note kept 60 percent of the size of a canvas wider than 2,000 px in a box that scrolls: on the canvases of the author that box opened on an empty corner (section 3.8), so the prototype dropped it. A large canvas is then an overview: see D22. Other option: full size in a box that scrolls, which starts at the top left corner.

**D14. A card whose text is longer than its box.** Recommended: the board cuts it, the list shows all of it. The sizes of the cards were made for the fonts of Obsidian, so the site cuts a little more than Obsidian. Other options: (2) a scroll inside the card; (3) a smaller text in the cards of the board.

**D15. Zoom and pan.** Changed by D28 after the first try of the author. The first version of this note asked for a press of a button before the wheel and a drag did anything, so that a board never took the scroll of its page: on his own canvases the author could not move the board and the wheel did not zoom. The buttons stay (zoom in, zoom out, whole canvas, full screen), and the module still only changes the `viewBox` of the picture (cards stay sharp, no `style` attribute).

**D28. The gestures of a board.** Recommended: the rules of the graphs of the site (R115, R122), with no press of a button first.

1. On the page of a canvas, where the board is the content: the wheel over the board zooms at the place of the pointer, and a drag moves the board. The smallest view is the whole canvas and the largest four times its size. At an end of that range the wheel scrolls the page, so it is never stuck over a board that cannot move: a page that opens on the whole canvas scrolls down as any page.
2. In a note, an embed is no scroll trap: the wheel scrolls the page, unless the board has the focus (a click or a drag gives it), the control key is held (the pinch of a trackpad) or the board fills the screen. A drag moves it. A line under the embed says it on a screen with a fine pointer.
3. A drag moves the board also when it starts on a card or on a link. A press that moves less than 5 px stays a click, so a link of a card still opens; the click that ends a drag opens nothing. The text of a card on the board cannot be selected: the drag has the mouse. The list form keeps text that can be selected.
4. On a touch screen: two fingers move and zoom the board, one finger scrolls the page; in the full screen, where no page is left, one finger moves the board.
5. With the focus on the board: the arrow keys move it, `+` and `-` zoom, `0` shows the whole canvas.
6. The module loads when the board is first used: when a pointer comes over it (no hover listener on a screen with no hover, R95), when it comes into view on a screen with no hover, or at the first wheel, press, touch or key; the events that come while it loads are kept and given to it, so the first wheel and the first drag are not lost.

Other options: (2) a press of a button first (the first version: no trap at all, but the board looks dead); (3) the wheel moves the board and the control key zooms, as Obsidian; (4) one finger moves the board on a phone too, as the global graph, which then needs a board that does not fill the screen; (5) text of a card that can be selected, and a drag only from the ground between the cards.

**D29. A picture of a canvas, to copy or to download.** A reader can take a canvas as an image, in PNG and in SVG. Recommended: a menu in the bar of the board (on the page and in the full screen) with four choices: copy as PNG, copy as SVG, download PNG, download SVG. A copy can fail by the browser or by the size; a download always works. A line under the bar says what happened (`role="status"`, so a screen reader says it). The embed has no menu: it is a preview with a link to the page, and the script of a note page stays as it is.

1. What the picture is: the whole canvas, not the part in view, in the theme and the mode that the reader sees, with the groups, the edges, their labels and the cards. It is made from the board of the page, so it holds what the page shows and nothing else: a card of a note that is not published is the same box with one sentence.
2. The SVG is a second drawing in plain SVG, not a copy of the board. The cards of the board are HTML in `foreignObject`: Inkscape, Figma and an image viewer do not draw it, and Safari makes no PNG from a picture that holds one. So the script reads the board as the browser laid it out and writes each line of text as a `text` element at its measured place, with its measured width (`textLength`), each fill and border as a rectangle, each list mark, check box and image. Colors are written as six hexadecimal digits and an opacity (a color of `color-mix()` has a form that only a browser reads). An image is data inside the file, at two times the size of its box, as a JPEG when it is heavy and has no transparency; an SVG image becomes a PNG. The file loads nothing: it opens with no network.
3. Fonts: the PNG is drawn with the Latin part of the font of the site, put inside the SVG that makes it. The SVG file that the reader gets has no font inside (the Latin and the extended Latin parts are 204 KB): another program takes a font of its system, and the measured places keep each line where it was.
4. The PNG: two pixels for each pixel of the canvas, when the browser can draw that. The limits are 64 million pixels and sides of 16,384 px on a desktop (every desktop browser draws that; the picture takes 4 bytes of memory per pixel while it is made), and 16 million pixels and sides of 8,192 px on a screen with a coarse pointer (Safari on a phone stops at 16.7 million). A canvas of 12,854 by 12,340 px is then a PNG of 8,164 by 7,838 px (64 percent of its size, its text can be read) on a desktop, and 32 percent on a phone, where the message says that the text may be too small and that the SVG keeps every detail.
5. The clipboard: a copy needs a secure address (the site, or `localhost`; not the address of the prototype on the local network) and the press of the reader. The picture is given to the clipboard as a promise inside that press (Safari asks for it), and the file of the pictures loads when the menu opens, so the press finds it ready. A PNG is copied as `image/png`. An SVG is copied as `image/svg+xml` with its source as text where the browser can (`ClipboardItem.supports`), else its source as text, and the message says which. With no clipboard, the message says to use Download.
6. The script loads at the first opening of the menu: 14.7 KB, 5.3 KB with Brotli. Nothing of it comes with the page.

Measured in Chrome with real clicks (`check-export.ts`), in the dark and the light mode: the invented canvas (a PNG of 3,752 by 2,112 px, an SVG of 53 KB), and of the second vault a canvas of 2,006 px (an SVG of 26 KB) and the largest one (a PNG of 8,164 by 7,838 px and 4.2 MB, an SVG of 1,261 lines of text and 3.1 MB with its 9 images). The clipboard was read back, and each SVG file was opened alone in a page with no style sheet and by ImageMagick (the SVG library of GNOME): the groups, the cards, the edges, the labels and the images are in their places; the letters are of another font there.

What the picture does not hold: an image of another site (the policy of the site lets the page read only its own files: a frame stands for it), a diagram and a formula inside a card, and the dots of the ground. On a small screen the menu is with the board, not with the list: the script measures the board, so the board must show.

Other options: (2) the board itself as a file, with its `foreignObject` cards and the styles, the fonts and the images written into it: less code and the exact look in Chrome and Firefox, but no other program opens it and Safari gives no PNG; (3) a picture made by the build: the same SVG as a file beside the page (`<path>.canvas.svg`) and a PNG for the share picture of the page (`og:image`). It needs no script, has an address that a reader can link to, and gives each canvas a picture in a search result or a post. Its cost: the build must lay out the text of the cards with no browser (the metrics of the fonts, and its own rules for lines, lists, tables and code, which the page gets from the browser), or run a browser, which the build does not do today; one file for each theme and mode, or one look for all; and the files of every canvas at each build. Not built; (4) a PNG only.

### 3.4 The embed in a note (e)

**D16. The embed of a canvas.** Recommended: `![[Plan.canvas]]` in a note is the board of the canvas, as wide as the column, with no button, and a link "Open the canvas" to its page. A link `[[Plan.canvas]]` leads to the page. A canvas that is not published is plain text. Inside a card, an embed of a canvas is a link. In the build it is one more case of the link mark in `page.ts`. Other option: an embed with its own buttons. An embed adds its HTML to the page of the note: the warning of a page above the HTML budget covers it.

### 3.5 The raw form, the search, the graph and the lists (f)

**D17. The raw Markdown form of a canvas (business rule 18).** Recommended: a Markdown text that the build makes from the shown canvas: the cards in the reading order (a text card as it is written, a file card as a link to its page, a link card as its address, a withheld card as its one sentence), a group as a heading, and each edge as a line (`North bed -> Compost basics: feeds`). It answers at `/-/md/<path>.canvas.md` and for a request that prefers Markdown. It is made after the filter of the build, in the same step as the page, so it shows what the page shows. Other options: (2) the JSON of the shown canvas, which Obsidian can open, as the raw form or as a second download; (3) no raw form.

**D18. The search.** Recommended: the canvas is in the title index with its file name, and Pagefind reads the list form only (the board has `data-pagefind-ignore`, so no text counts two times). An embed is not read on the page of the note.

**D19. Backlinks and the graph.** Recommended: a note on a card of a published canvas gets the canvas as a backlink, and the canvas is a node of the graph with an edge to each note on its cards and in its text cards. Other option: neither in the first version.

**D20. `llms.txt`, the sitemaps and the lists.** Recommended: in the sitemaps and in `llms.txt` (with its Markdown form), in the list of its folder and in the recent pages, with a "Canvas" badge; not in the feeds; no note type and no hub. The `noindexFolders` apply. A tag in a text card is a link to its tag page when that page exists, and does not put the canvas on it in the first version.

### 3.6 The URL (g)

**D21. The URL of a canvas page.** Recommended: the vault path with its ending, in the encoding of a note (ADR 0005): `/10+Garden/Garden+plan.canvas`. A note `Garden plan.md` beside it keeps its own URL. The other forms redirect as for a note (another letter case, the file name alone), and the rename journal gives the former paths. One collision: a note named `Garden plan.canvas.md` has the same canonical URL: the note wins, and the tool holds the canvas with a message.

What an existing URL of the live site does today, measured on 2026-12-01 on the public file list of the site: no `.canvas` file is published (34,763 files: 20,780 notes, the rest images and media), and 25 links in 20 published notes name a `.canvas` file. A URL that ends in `.canvas` answers 200 with the shell of Obsidian Publish, as every path does, and shows no canvas. So business rule 1 has nothing to keep for canvases: no redirect is needed. The attachment URL of R45 (`/-/attachments/<key>/<name>.canvas`) exists only on the new site and ends with D1.

### 3.7 Budgets and mobile rules (h)

Measured on the prototype, with Brotli, for the sample canvas (12 nodes, 8 edges, 2 note cards):

| Part                                             | Raw         | Brotli       | Budget of R57                          |
| ------------------------------------------------ | ----------- | ------------ | -------------------------------------- |
| The fragment of the page (board and list)        | 16,382 B    | 2,540 B      | in the 30 KB of the HTML               |
| The board alone                                  | 9,650 B     | 1,951 B      | the list costs 0.6 KB more with Brotli |
| The component classes of a canvas (not minified) | about 17 KB | about 2.4 KB | in the one CSS file of 12 KB           |
| The script with the page (buttons, first events) | 2,354 B     | 916 B        | in the 10 KB of script                 |
| The zoom and the pan, at the first use           | 5,263 B     | 1,994 B      | no budget yet                          |
| The pictures, at the first opening of their menu | 14,654 B    | 5,345 B      | no budget yet                          |

Recommended: a canvas page keeps the budgets of the default note page (PERF-20). A canvas above the HTML budget gives a warning of the build, as a large note does; the limit of D7 keeps most below it. Proposed budget of the extra: at most 1 KB of script with the page, at most 5 KB at the first use of a board, and at most 8 KB at the first opening of the menu of the pictures. Open: whether the component classes fit in the one CSS file (its size today was not measured here: no build was run), or come as a file that only a page with a canvas links.

The mobile rules (section 15.1.1 of the spec): the buttons and the switch are 44 px on a touch screen, a hover changes only colors, the page never scrolls sideways (checked in each screenshot), the list is the default below the medium breakpoint, and the images of the cards load lazily.

### 3.8 What the canvases of the author raise

A second run, on 15 canvases of one folder of the vault of the author, read through `import.ts` into a folder that git ignores, with the rehearsal content store as the state of what is published. Nothing of them is in this repository: the numbers below are counts.

| Measure                        | Value                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| Canvases that the reader takes | 15 of 15, with every node and every edge; one key of a plugin was dropped                          |
| Nodes and edges                | 7 to 160 nodes (631 in all), 6 to 156 edges; 65 groups, 466 text cards, 99 file cards, 1 link card |
| Width of the frame             | 951 to 12,456 px; 8 of 15 are wider than 2,000 px, 2 are wider than 11,000 px                      |
| File cards of notes            | 95: 60 of published notes, 35 of notes that are not published (on 2 canvases)                      |
| File cards with a heading      | 34: 23 name the first heading of the note, which is its title; 11 name another heading             |
| Text cards with no text        | 29                                                                                                 |
| Pairs of cards that overlap    | 15                                                                                                 |
| Colors as a hexadecimal value  | 24 nodes                                                                                           |
| The fragment of a page, raw    | 9.5 KB to 340 KB                                                                                   |
| The fragment of a page, Brotli | 1.3 KB to 29.4 KB: the largest is just under the 30 KB of the HTML budget                          |
| The build of the 15 fragments  | 0.6 s                                                                                              |

The rule for the files of the cards in this run: a file card of an image is an attachment of the canvas (D8, as a file of a note by R45), so it is copied unless it is in a folder of the deny list; a file that a text card or a note of a card embeds is copied only when a published note lists it. 14 files were copied, and a published note already lists 11 of them.

What broke in the prototype, and is corrected with a test on invented data: the box that scrolls opened on an empty corner of a large canvas (D13); the page of a phone scrolled sideways when a card of the list held a wide table; an edge that turns beyond its nodes was cut by the frame; a card of the first heading of a note showed the title two times and the whole note; a card that lies on another one could be drawn under it; a card with no text made an empty box in the list.

**D22. A very large canvas.** The static board of a canvas of 12,000 px is an overview at one eighth of its size: the frames and the labels of the groups can be read (the prototype makes the label of a group grow with the canvas, up to the width of its group), the text of a card cannot. Recommended: keep it so. The overview, then the zoom or the list to read; the label of an edge keeps its size, because a canvas can have a hundred of them. Other options: (2) the first view on the first group; (3) one page per group; (4) a size limit above which a canvas is the list and a picture.

**D23. A file card that names a heading.** Recommended: a card of the first heading of its note, when that heading is the title, is a card of the note (one title, the start of the text; done in the prototype). A card of another heading shows that section, cut as a note is (D7); the prototype shows the whole section.

**D24. A link card of a video.** A link card is as large as the player that it held in Obsidian, and a plain link leaves it empty. Recommended: the video card of the site (CARD-09: the still image, the player after a click) for an address of a video, a plain link card for every other address.

**D25. A text card with no text.** Authors use it as a shape or as a point where edges meet. Recommended: the board draws its box; the list leaves it out, unless an edge leads to it or from it, and then it is named "An empty card" (done in the prototype).

**D26. Cards that overlap.** Recommended: where two cards overlap, the board draws the lower one of the file first (JSON Canvas lists the nodes from the lowest to the highest), so a small card on a picture stays on it; everywhere else the reading order holds (done in the prototype, which for this gives up the grouping of the cards in the board; the list keeps it). Other option: the order of the file for the whole board.

**D27. A canvas with many cards of notes that are not published.** One canvas of the run has 26 such cards among its 160 nodes: boxes with one sentence. Recommended: the plan of the tool says, for each canvas, how many cards will be withheld and for which notes (in the tool only, never in the store), so the author publishes those notes first, or accepts the boxes. Other option: the choice of D6 per canvas (leave the cards out). The same holds for a text card whose one line is an embed that cannot show (a view of a plugin, a file that is not published): it shows its link text as plain text today, and should be a withheld card.

What still looks poor after the corrections: the text of a card is at the top of its box, where Obsidian often shows one line in the middle; the fonts of the site make a text a little longer than in Obsidian, so some cards cut their last line; many edges that cross a large canvas are thin lines in the overview.

## 4. What must be built two times (business rule 17)

In both implementations of the publishing logic, with shared cases (a new `fixtures/canonical/canvas.json`) and the parity test: the selection of a `.canvas` path; the guards (the deny list, and the ignore list of D2); the reader of a canvas and its allow list; the withheld cards and the exact bytes of the cleaned canvas (a new section of `Canonical Form.md`, written first); the `links` and the `attachments` of the entry; the entry of a canvas in the manifest and its strict read; the technical update of D5; the unpublish, the takedown and the forced removal; the renames of a canvas in the rename journal; the fingerprints of R108 on the source of a canvas (Obsidian writes the file again at each move of a card, so a canvas is often "changed"); the MCP tools. The state property `public_note` has no place in a canvas: the manifest alone holds the state.

In the build only (TypeScript): the reader of the cleaned canvas, the second filter, the layout, the edges, the renderer, the page, the embed, the Markdown form, the search, the graph, the sitemaps, the resolver map, and the tests of the budgets and of the UI.

## 5. A cut into tickets

Thin vertical slices. Each is blocked by the ones named.

1. **Decisions and rules.** The answers to D1 to D21 as a row of `decisions.md`, the section "Canvases" of `Canonical Form.md`, one business rule for the cards, and the terms of the glossary (canvas, card, board, cleaned canvas, withheld card). Blocks every other ticket.
2. **A canvas is no attachment.** A link to a `.canvas` file gives no item of `attachments`, in both implementations; the form `embed-canvas` shows plain text. Closes the leak of R45. Blocked by 1.
3. **Publish a canvas (tool).** Select a `.canvas` path from the command line and the MCP tools, the deny list, the cleaned canvas with its withheld cards, the manifest entry, the unpublish, the takedown and the forced removal; both implementations, shared cases, parity. Blocked by 1 and 2.
4. **The page of a canvas (build).** The cleaned canvas of the content store, the second filter, the board and the list with no script, the cards of each kind, the URL and its variants in the resolver map, invented canvases in the fixture vault, the test that a card of a note that is not published shows no path and no text, and the budgets. The three acceptance criteria of issue 82, but for the embed. Blocked by 3.
5. **The embed and the link in a note.** Blocked by 4.
6. **Zoom, pan and full screen**, with the UI tests in WebKit and the mobile rules. Blocked by 4.
7. **The Markdown form**, Markdown on request and `llms.txt`. Blocked by 4.
8. **Search, sitemaps, lists, backlinks and graph.** Blocked by 4.
9. **The ignore list of files with no properties** (D2), with the flow of the guard edits. Blocked by 3.
10. **Technical updates and renames of a canvas** (D5, the rename journal, the fingerprints). Blocked by 3.
11. **The publication center of the plugin** lists canvases. Blocked by 3.
12. **The image behind a group, the six color tokens with their contrast tests, and the image variants in cards.** Blocked by 4.

## 6. The prototype

`prototypes/canvas/` on the branch `prototype/82-canvas`. It is a page of its own on a small server (port 4182), not a page of the real site build: a canvas can reach the build only through the publishing tool, which this work does not change, so a page of the real build would read the same invented data from outside the content store; and the work was limited to two builds. It uses the real parts where they exist: the Markdown processor of the site (`markdownProcessor()`), its page step (`SitePages`, so a link to a note that is not published is plain text by the same code as on a note page), the link rules of the tool (`linksOf()`), the URL functions of the resolver, the style sheet of the site compiled by Tailwind with the component classes of the canvas (`canvas.css`), and the rule of the page policy (`inlineCodeOf()` runs on every page that the server gives).

What it shows, on an invented vault (`vault.ts`, `data/`):

- A canvas page with cards of each kind (text with a list, a highlight, a task list and a callout; a note; one heading of a note; an image; a PDF; a link), two groups, eight edges with labels, sides, both ends and colors (presets and hexadecimal), and one card that points to a note that is not published.
- The same canvas as an embed in a note, and a link to a second canvas.
- The board and the list with no script (`?script=off`), in both themes and both modes; the list on a phone; the zoom and the pan after a press of a button.
- The gestures of D28, checked with real events: `bun prototypes/canvas/check-gestures.ts` drives Chrome through the DevTools protocol with the wheel, the buttons of the mouse, the keys and the touches, on the page and on the embed, on a desktop and at the size of a phone, and reads the `viewBox` and the scroll of the page before and after (`--extra`: also the largest and the smallest canvas of the second vault).
- The pictures of D29, checked with real clicks: `bun prototypes/canvas/check-export.ts` opens the menu, copies and downloads the PNG and the SVG, reads the clipboard back, checks that the SVG is plain SVG that loads nothing and that the PNG has the expected size and is not blank, and opens each SVG file alone (`--extra`: also two canvases of the second vault; the files go to `.content/exports-82/`).
- The proof for the card that is not published: `site.spec.ts` checks that the text that would reach the content store and every page hold no path, no name, no heading and no text of that note.

A second vault, outside git: `bun prototypes/canvas/import.ts <vault> <folder of the canvases> <copy of the content store> <site of the notes>` copies the canvases of one folder of a vault, and what their cards may show, into `.content/real/`. When that folder exists, the server lists these canvases in its header ("Canvases of the vault"), and `bun prototypes/canvas/shoot.ts --extra` takes a picture of each one. A link of a card to a published note leads to the site of the notes that the command names.

Run it: `bun prototypes/canvas/serve.ts`, then `http://localhost:4182`. The tests: `bun test --isolate prototypes/canvas`. The screenshots: `bun prototypes/canvas/shoot.ts` (into `.content/shots-82/`).

Limits of the prototype: the renderer writes HTML as text (the build would work on the HTML tree, as `page.ts`); the ids of the content of a card are removed from the board and are not made unique in the list; a note card holds the start of its note, but a card of a heading holds the whole section; the cards of the board are not grouped for a screen reader (D26); a group has no image; the six preset colors take tokens that exist; a card with a hexadecimal color has no color in the list; the full screen is the plain API of the browser, with no fallback for an iPhone.

## 7. Not verified

- The board in WebKit and in Firefox: only Chrome was run (desktop of 1,600 by 1,000 px, and the phone emulation of 390 by 844 px). No real phone.
- A screen reader on the board and on the list.
- The pictures in Safari and in Firefox, and in Inkscape and Figma: only Chrome made them, and Chrome and ImageMagick opened the SVG files. The full screen and a phone were not tried for the menu.
- The touches on a real phone, and a trackpad: the pinch, the two fingers and the wheel were sent by the DevTools protocol. In headless Chrome, a second page takes no touch after a pinch on the first one, so each check of a phone runs in its own browser; whether a real phone does the same is not known.
- The budgets of R57 as times (Lighthouse), and the size of the one CSS file with the classes of a canvas.
- Whether Obsidian keeps a top-level key that it does not know in a canvas file (D2).
- What the live site shows today for a link to a canvas (its shell needs a browser).
- The times of a large canvas in a browser (the largest of the run has 160 nodes and 156 edges): only its bytes and its pictures were checked.

## Sources

- https://jsoncanvas.org/spec/1.0/ and https://github.com/obsidianmd/jsoncanvas (`spec/1.0.md`)
- https://www.npmjs.com/package/@quartz-community/canvas-page (1.1.7) and https://github.com/quartz-community/canvas-page (commit `c2af1f1`)
- https://obsidian.md/help/publish/limitations
- The public file list of the live site (Obsidian Publish), read on 2026-12-01: counts only
- `documentation/plans/decisions.md` (R45, R50, R57, R95), `documentation/plans/spec-v2.md` (REN-11), `documentation/Canonical Form.md`, `documentation/adr/0005-vault-path-is-the-canonical-url.md`, `apps/site/src/page-policy.ts`
