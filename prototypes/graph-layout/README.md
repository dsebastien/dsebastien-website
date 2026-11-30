# Prototype: a nicer global graph (issue 152)

A throwaway prototype. It shows the global graph of today and three layout
variants on the real graph data, on one page, so that the author can choose
on what he sees. Nothing here goes into the site as it is: the choice becomes
a decision record, then the build.

## How to run

The real graph data is not in git. Put a graph data file of the site (the
`/-/graph/data.json` of a build) at `.content/graph-152/data.json`, then:

```sh
# 1. The places of the variants (about 12 s; writes .content/graph-152/layout-{A,B,C}.json).
bun prototypes/graph-layout/layouts.ts .content/graph-152/data.json --now

# 2. The page, on port 4152 of every address (a phone on the same network can open it).
bun prototypes/graph-layout/serve.ts

# 3. Optional: the screenshots (Chrome through the DevTools protocol, the server must run).
bun prototypes/graph-layout/shoot.ts <list of shots> .content/graph-152/shots
```

Open `http://localhost:4152`, or `http://<this machine>:4152` on a phone.
`layouts.ts A` (or `B`, `C`) computes one variant only; `--now` also times
the layout of today on the same graph.

The page: the switcher "Now / A / B / C" (the selected note stays selected
across the variants, so one note can be compared in each), the light and
dark mode, the wheel, a drag, a pinch and one finger to zoom and pan, the
buttons zoom in, zoom out and whole graph, a search of the titles, a card for
the selected note, a legend of the type families. A pointer over a node
lights its neighborhood (only on a screen with hover, R95), a tap selects a
node and lights it too (R122). Query parameters for the screenshots: `v`,
`theme`, `center` (a node index), `zoom` (times the whole view), `select`,
`legend=open`.

The graph has 20,731 notes and 119,488 links. It is dominated by hubs: one
folder note has more than 10,000 links, about twenty notes have 1,000 to
5,000, and most notes have 3 or 4 links, all to the same few hubs. This is
why the layout of today is one ball with opaque fans of edges: every leaf is
pulled to the same hubs, and every edge to a hub is drawn at the same weight.

## The drawing (A, B and C)

The three variants share a new drawing. The layout of today ("Now") keeps
the drawing of today.

- A node is never drawn larger than its disc in the layout, so a hub never
  covers its neighbors: the radius is the radius of R122, capped by the
  layout radius times the zoom, with a floor of about 1 px. The layouts keep
  a gap between all discs (the radius of R122 at zoom 1, plus 2 units).
- The edges are thin, and the alpha of an edge falls with the degree of its
  larger end (five alpha steps, 0.03 to 0.3): an edge to a hub of thousands of
  links says little, an edge between two small notes says much.
- Level of detail. Far away, B and C draw one bundle per pair of linked
  groups (its width by the number of links) and no single edge; A draws only
  the edges between notes of at most 150 links. Near, all the edges with an
  end in view and the other end not far away are drawn.
- Labels. B and C name their groups in a pill (surface color, text of the
  page, so AA in both modes) from the first view. A names its largest hubs
  from the first view. Zooming in shows the labels of the hubs, the most
  linked first, never one over another, cut to fit the screen. The text has a
  halo of the background (AA on any part of the picture).
- A lit neighborhood dims the rest to 20 percent, draws its edges in the color
  of a selection (fainter when there are many) and shows only its labels.
- On a screen held upright, A turns by a quarter when the picture is wide,
  and B and C use a second, taller arrangement of their discs (computed at
  build time, a few hundred bytes). The phone view fills the screen. "Now"
  stays as it is.

## The variants

The compute times are of one run of `layouts.ts` with Bun on the machine of
the author (Windows), the layout of today on the same run for comparison.
The bytes are measured with Brotli at quality 11 on the data file with the
places of the variant: the data file with the places of today is 441,592 B
here. A change of the places changes how well Brotli packs the file, so the
"places" line is a change, not an addition.

|                                        | Now   | A          | B          | C                                        |
| -------------------------------------- | ----- | ---------- | ---------- | ---------------------------------------- |
| Compute time                           | 5.4 s | 8.1 s      | 3.2 s      | 0.24 s                                   |
| Places, change of the data file        | 0     | −2.4 KB    | +2.1 KB    | −4.2 KB                                  |
| Groups (ids, labels, tall arrangement) | none  | none       | +3.8 KB    | 0.3 KB alone, 0 if the page derives them |
| Extra script (estimate)                | 0     | about 2 KB | about 3 KB | about 3 KB                               |

The whole prototype page script is 15.9 KB minified and 6.0 KB with Brotli,
search and card included; the extra script above is the part that is new
against `view.ts` (the drawing, the levels of detail, the group labels and
bundles, the tall arrangement). All are far under the budget of 60 KB, and
the data stays under 600 KB (R57).

### Now: the layout of today

The places of the data file, drawn as today: d3-force style, 300 steps,
edges at alpha 0.45.

- Good: nothing to build.
- Weak: one dense ball, hubs drawn as large discs over their neighbors,
  opaque fans of edges, most of the screen empty, no label at the first view,
  no readable group. On a phone it is a small blot in the middle.

### A, "tuned force": ForceAtlas2

ForceAtlas2 (Jacomy et al., 2014) on the main component: a repulsion by the
degree (mass = degree + 1), the LinLog mode (the attraction grows with the log
of the distance, so the groups split), the adaptive speed of the paper, 500
steps with Barnes-Hut. Then the layout is scaled to a fixed density and a
pass removes every overlap. The small components and the notes with no link
go on a tidy shelf under the main body. "Dissuade hubs" was tried and left
out: it pushes the hubs to the edges, and here the hubs are what names the
parts.

- Good: the parts of the garden show (the media blobs, the knowledge notes,
  my own work, the people), with clear space between the media blobs and the
  rest. Organic and still one connected picture. No overlap when zoomed in.
  No extra data.
- Weak: the slowest (8 s, 1.5 times the layout of today; it grows with the
  graph). The middle of the main body stays a dense mesh of small groups. The
  parts are not named, only the hubs; a hub label can sit far from the middle
  of its part. The shelf of small parts looks a bit lost under the body.

### B, "communities": Louvain, then discs

Louvain communities (deterministic, resolution 2, which gives about twenty
groups), the small ones merged into the group they link most to. Each group
is laid out on its own (ForceAtlas2, mass by the square root of the degree,
which keeps the hubs from emptying a ring around them), then placed as a disc:
a small force layout pulls the linked groups together and a hard separation
keeps a gap between all discs. Each group is named by its member with the
most links inside the group (a folder note last, its title names a folder,
not a topic).

- Good: the most readable map. Topic groups that a reader recognizes, named
  from the first view, each in its own space, linked groups side by side.
  Inside a group the structure stays organic. The fastest of the force
  variants (3.2 s).
- Weak: about 3.8 KB more data. The groups follow the links, not the
  folders, so a few names are less clear (a group named after an index note).
  The largest media group shows a ring inside its disc (two kinds of leaves
  with different hubs): true, but it looks like an artifact. Long edges
  between groups cross other discs when zoomed in.

### C, "islands": folders, then sunflowers

The groups come from the data of the file: the folder of a note (three
levels), the folder note in the island of its folder, the folders with fewer
than 15 notes in one island. Each island is a sunflower (Vogel's spiral), the
most linked notes in the middle; the islands are placed by their links as in B.

- Good: the tidiest and the cheapest: 0.24 s, and no extra data (the page can
  derive the islands from the folders that the file already holds). Every
  note sits on a regular grid, so no node is hidden and the zoomed view reads
  like an index. The islands match the folders that the author knows.
- Weak: the least organic. Inside an island, the place of a note says only
  "how many links", not "linked to what": the structure inside the folders is
  lost. Large folders become large uniform discs, and two folders with the
  same name need the name of the folder above.

## Recommendation

B. It is the only variant that answers point 1 of the issue (show the
structure of the garden, not one ball) and points 2 and 4 (space between the
groups, a phone view that fills the screen) at the same time, for about 4 KB
of data and less compute time than the layout of today. Take from C its
labels by folder as an option of the label (a community whose members are
mostly in one folder can take the folder name), and keep the drawing of the
three variants for any choice. A is the fallback if the author does not want
groups at all.

## What this prototype does not check

- The budgets in the real build (the numbers above are estimates), the
  determinism across JavaScript engines (A uses `Math.log`, B and C
  `Math.cos` and `Math.sin`: the same runtime gives the same bytes, another
  runtime may differ in the last bit), the local graph of a note.
- A real phone: the phone shots are Chrome with the size, the touch and the
  media of a phone.
- Keyboard focus order and screen reader text of the new controls.
