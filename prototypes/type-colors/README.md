# A color per note type (issue 140)

The prototype that compares three ways to give each note type its own badge color. This branch is not merged.

- `index.html`: the page to open. One file, no request, no script: the controls are radio buttons that CSS reads with `:has()`. It shows the title band of a note page, a recent list, a grid of the badge of every note type, and the WCAG contrast table, for the theme (Aurora, Signal), the mode (dark, light) and the way (A, B, C, and "Now", the one color of today) that the controls select. The default is Aurora, dark, A.
- `generate.ts`: writes `index.html`. It computes every color (OKLCH to sRGB) and every contrast ratio.

Open `index.html` in a browser, on the computer or on the phone (send the file, or serve the folder: `bunx serve prototypes/type-colors`). After a change:

```bash
bun prototypes/type-colors/generate.ts && bunx prettier --write prototypes/type-colors
```

The tokens (surfaces, text, radius, padding, fills of the band and the cards) are the values of `apps/site/src/styles/themes/aurora.css` and `signal.css`. The badge is the `badge` utility of `components.css` (radius 0.375rem, padding 0.125rem 0.625rem, 0.75rem semibold uppercase), with two additions so that it does not look flat: a fill that goes 0.06 darker from top to bottom, and a thin light line at its top.

## The badge in each way

Every badge has white text on a colored fill and a 1 px edge of the same hue. In the dark mode the edge is lighter than the fill, so that the badge stands out on the dark surfaces; in the light mode the edge is darker than the fill.

### A: a color per family

One hand-picked OKLCH hue and chroma per family:

| Family                    | Hue | Chroma | Types                                                                                                           |
| ------------------------- | --- | ------ | --------------------------------------------------------------------------------------------------------------- |
| Knowledge notes           | 292 | 0.17   | AI wiki article, literature note, dot, permanent note, expression, quote, map of content                        |
| My work                   | 354 | 0.19   | my poem, my quote, my story, article, newsletter, news, my book, product, Knowii event transcript               |
| Library: reading          | 68  | 0.14   | book, comic, comic series, manga, poem                                                                          |
| Library: screen and games | 200 | 0.12   | movie, TV show, TV season, anime, video game, board game, board game item                                       |
| Library: music            | 145 | 0.15   | album, music recording, music work, music theory, guitar arrangement, guitar chord, strumming pattern           |
| People                    | 250 | 0.16   | person, music artist                                                                                            |
| Others                    | 260 | 0.03   | folder note, personal note, and every type that is not in `type-labels.ts` (the page shows `recipes` as a test) |

The site has no journal type and no action or project type (`type-labels.ts` lists none), so these families have no member. A new one of these types falls in "Others" until it gets a family. Knowledge notes keep the violet of the badge of today.

The generator starts at the lightness of the theme and mode (see C) and lowers it until white text reaches 4.6:1, then moves the edge until it reaches 3.1:1 on every surface.

### B: a color per type

A hand-picked hue and chroma for each type, in the hue zone of its family of A, with a chroma that alternates between neighbors so that two neighbors differ. The same lightness rule as A. A type that is not in the table takes the color of "Others". With 39 types, neighbors in one family are 8 to 12 degrees apart: a reader sees the family, and tells types apart only side by side.

### C: a hue from a hash

The hue is the FNV-1a hash (32 bits) of the canonical name of the type, modulo 3600, in tenths of a degree. The lightness and the chroma are fixed per theme and mode:

| Theme and mode | Fill L | Fill C | Edge L |
| -------------- | ------ | ------ | ------ |
| Aurora dark    | 0.55   | 0.16   | 0.80   |
| Aurora light   | 0.52   | 0.16   | 0.44   |
| Signal dark    | 0.54   | 0.15   | 0.78   |
| Signal light   | 0.52   | 0.15   | 0.44   |

A color out of the sRGB gamut keeps its lightness and hue and loses chroma (CSS Color 4). Nothing is tuned per type. A new type gets a color with no change. The cost: the hues are not spread evenly. 17 neighbor pairs of the 40 types are less than 5 degrees apart, ten types are between 286 and 318 (violet), and there is no type between 20 and 55 or between 194 and 211.

## Contrast

For each type: white text on the lighter end of the fill (at least 4.5:1), and the edge on the worst of the background, surface, surface elevated, well and glow of the theme (at least 3:1, because the edge carries the shape of the badge). A type passes when both pass. The counts cover the 39 types of `type-labels.ts` and `recipes`:

| Way            | Aurora dark | Aurora light | Signal dark | Signal light |
| -------------- | ----------- | ------------ | ----------- | ------------ |
| A: per family  | 40/40       | 40/40        | 40/40       | 40/40        |
| B: per type    | 40/40       | 40/40        | 40/40       | 40/40        |
| C: hash        | 40/40       | 40/40        | 40/40       | 40/40        |
| Now: one color | 40/40       | 40/40        | 0/40        | 40/40        |

C passes with no tuning because its fixed lightness is low enough: the lowest text ratio is 4.57 (Aurora dark), close to the limit: with a lighter fill, C would fail first on these types (guitar arrangement, music recording, personal note). "Now" fails in Signal dark because the edge `#d10070` of today has 2.31:1 at worst on the slate surfaces (the text passes).
