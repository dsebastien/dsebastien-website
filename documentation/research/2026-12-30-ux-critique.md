# UX critique of the live site (issue 233)

Date: 2026-12-30. The live site at commit `71c629e2`. This is a critique, not a plan: nothing here is decided or built. The author picks recommendations, and each pick becomes a ticket.

**Answer: the site is fast, solid and accessible, but it shows the empty parts of a note more clearly than the full parts.** Six in ten notes have at least one heading with nothing under it, every media note among them, while the facts of the note stay in a closed panel. A first visitor also does not learn whose garden this is or where to start. Several fixes are requirements of spec v2 that are not built yet: PAGE-08, PAGE-09, PAGE-15 and PAGE-18.

## 1. Method and limits

- 20 pages (home, nine kinds of note, search, library, recent, type index, type hub, tags, folders, graph, statistics, "not found") at three sizes: phone 390 × 844, tablet 820 × 1180, desktop 1440 × 900.
- axe-core 4.14 (WCAG 2.0, 2.1 and 2.2, A and AA): all 20 pages in the dark mode on phone and desktop; 12 of them also in the light mode on phone and desktop, and in the dark mode on tablet; one note page with the palette, the properties, the local graph and the reader mode open.
- Loading: median of three runs on an emulated phone (1.6 Mbit/s, 150 ms latency, processor four times slower).
- Counts over the 21,716 published notes, by a script.
- By hand in a scripted browser: palette, a typing error, a search with no exact result, folder drawer, More menu, local graph, properties, the Tab key, Back from a note to a list.
- Limits: Chrome only, no real phone, no screen reader, no interview or test with a reader. The effects below are expectations, not measures. All byte figures of recommendations are estimates with Brotli; the budget check decides.
- The screenshots, the names of the pages and the traffic figures are in the private repository of the project (`reviews/2026-12-30-ux-critique/`), because this repository is public.

## 2. What works, and must stay

1. **Speed.** On the emulated phone the first and the largest paint come together at 1.1 to 1.8 s, with 89 to 137 KB per page. No page has a script error or scrolls sideways.
2. **Accessibility.** One violation on all the tested pages (finding 15). The skip link is the first stop of the Tab key.
3. **The palette.** "How to take notes" gives seven good titles. It opens with a key, a button and the search of the home page.
4. **Related notes say why.** "Linked both ways" or "Same tag" is better than a list with no reason.
5. **The phone.** Panels fill the screen, the title is on the first screen, and Back returns to the same place of a long list.
6. **The "not found" page** offers a filled search, the recent notes and the note types.

## 3. Findings

### 3.1 Navigation

1. **A note does not show the maps that hold it.** 90% of the notes that are not media, and 99% of the media notes, are linked from a map of content. The page names only the note type in its breadcrumb. The way up goes to an alphabetical list of thousands of notes, not to the subject (PAGE-09).
2. **The header of the desktop gives its first place to the choice of a theme.** The four other controls are three icons and the search. No word leads to the maps, the topics or the author. On a phone the theme is already inside the Appearance menu.
3. **The menu icon of the phone opens the folder tree.** A reader expects the pages of the site there and gets the storage structure of the vault, with numbers in the folder names.

### 3.2 Findability

4. **The lists show titles only.** The hub of the permanent notes starts with names that begin with a digit, then runs from A to Z over 42 pages. No description, no best notes, no jump to a letter (NAV-09).
5. **Descriptions exist and the reader does not see them.** About 3,600 published notes have a `description`. It is not under the title of the note (PAGE-08), not in the hubs, and not in the title results of the search.
6. **The search page jumps.** When the results arrive, they push the footer down. The layout shift is 0.37 to 0.50 on a phone and 0.20 on a desktop, also on a fast connection. Google calls more than 0.25 poor, and our own limit for a note page is 0.02.
7. **A typing error in the palette works by luck.** One wrong spelling found its note only because the wrong spelling is in the text index. #280 covers titles.

### 3.3 Serendipity

8. **The backlinks repeat the title of the page.** On a hub note, 39 of the 50 backlinks show, as their "sentence around the link", only the title of the note that the reader is on. They come from "Related" lists. They fill about ten phone screens and say nothing.
9. **Related notes come late on a long note.** On a long article they start at phone screen 14 of 24. A reader who stops halfway never sees them.
10. **The random note is hidden.** It is a command of the palette and nothing else. A visitor who does not know the palette never finds it.
11. **The home page mixes everything in "recently added".** A concept, a news item and four board games stand side by side. It is honest, but it does not tell a visitor what the garden is good for.

### 3.4 Ease of use

12. **Empty sections.** 13,272 of the 21,716 notes (61%) have at least one heading with nothing under it: every movie, show, anime, video game and board game, and nine person notes in ten. A movie page is a cover and six empty headings, and "On this page" lists the empty headings too. PAGE-15 says "no empty section and no empty row" for media notes.
13. **The facts are in the closed panel.** All movies have a release date, directors, a running time and categories; 97% of the board games have a number of players. The page shows none of them until the reader opens Properties, where they stand between technical fields.
14. **The newsletter bar shows at once on a short note.** The rule is "after 30 percent of the note". On a short note, 30 percent is on the first screen, so the bar covers a tenth of a phone screen before the reader reads a word. On a long note the rule works as intended.
15. **Folder tree: the name for a screen reader differs from the visible text** (WCAG 2.5.3, level A). The label says "…, 483 notes" and the screen shows "… 483". A person who uses voice control can fail to open the folder. Three elements on `/-/folders`.

### 3.5 Engagement

16. **The site does not remember the reader.** No sign of what was read, no list of kept notes, nothing about what is new since the last visit. A second visit is the same as the first.
17. **A page ends with a list, not with a next step.** After a note come six related notes, two products, up to 50 backlinks and a newsletter form. Nothing says "read this one next".

### 3.6 Trust and first visit

18. **The home page does not say who writes.** "Sébastien's Notes" and "a digital garden" assume that the visitor knows both. The link "About" is at the bottom of the footer. The place for "start here" exists in the spec (NAV-02) and is empty (#2).
19. **A note written by an AI does not say so.** The property `ai_generated` drives no visible line (PAGE-18): it is one row of the closed panel. Only the AI wiki articles have a type name that tells it.

## 4. Recommendations (MoSCoW)

### Must

| Id  | Recommendation                                                                                                                                                                                 | Reason             | Expected effect                                                               | Bytes per page               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------- | ---------------------------- |
| U1  | Leave out a heading with no content, on the page and in the outline, for every note type                                                                                                       | 12, PAGE-15        | The first impression of six notes in ten changes from "unfinished" to "short" | Fewer                        |
| U2  | A visible facts box on media notes: year, makers, length or players, categories, rating. Public keys only (#6)                                                                                 | 13, PAGE-15        | A media page answers its first question with no click                         | + 300 to 500 HTML, + 200 CSS |
| U3  | The newsletter bar waits for a real scroll (half a screen) as well as for the 30 percent, and stays away from a note that fits on the screen; the form at the end of the note is there already | 14                 | The reader meets the text before the form                                     | + 50 script                  |
| U4  | Keep the height of the result list on the search page while the results load                                                                                                                   | 6                  | Layout shift near 0                                                           | + 50 CSS                     |
| U5  | Home: one line about the author with a link to "About", and three or four "start here" links to maps or guides that the author picks                                                           | 11, 18, NAV-02, #2 | A new visitor knows whose notes these are and has a first click               | + 300 HTML                   |
| U6  | A visible line on a note that an AI wrote                                                                                                                                                      | 19, PAGE-18        | Trust: the reader learns it from the author                                   | + 60 HTML                    |
| U7  | Folder tree: the accessible name starts with the visible text                                                                                                                                  | 15, DES-11         | Voice control works, no violation left                                        | 0                            |

### Should

| Id  | Recommendation                                                                                                                      | Reason        | Expected effect                                                                         | Bytes per page                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| U8  | "Part of": up to three maps of content under the title                                                                              | 1, PAGE-09    | Almost every note gets a way up to its subject, also for a visitor from a search engine | + 150 to 300 HTML                            |
| U9  | A backlink shows no sentence when the sentence is only the link; the first ten show, the rest is in a fold                          | 8, 9          | The end of a hub note is about ten phone screens shorter                                | Fewer                                        |
| U10 | The description under the title ("In short"), in the title results and in the type hubs                                             | 4, 5, PAGE-08 | The reader judges a note before the click                                               | + 100 on a note; about + 4,000 on a hub page |
| U11 | Type hubs start with the twelve most linked notes, then a row of letters, then A to Z                                               | 4, NAV-09     | A hub becomes a place to discover, not an index                                         | + 1,000 on a hub page                        |
| U12 | "Read next": one note, the strongest related note, right after the text                                                             | 9, 17         | One clear next step                                                                     | + 100 HTML                                   |
| U13 | A visible "Random note" on the home page and at the end of a note, shown only with scripts                                          | 10            | The palette command becomes a feature that visitors use                                 | + 100 HTML, the script exists                |
| U14 | Header of the desktop: move the theme into an Appearance menu, as on the phone, and use the space for two words: "Maps" and "About" | 2, 18         | The header leads to content                                                             | + 100 HTML                                   |
| U15 | The phone menu starts with the pages of the site (maps, types, tags, recent, random, about), then the folders                       | 3             | The menu does what its icon promises                                                    | + 200 HTML                                   |

### Could

| Id  | Recommendation                                                                                                         | Reason | Expected effect                                                 | Bytes per page                    |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------- | --------------------------------- |
| U16 | Read notes look different in lists and backlinks (backlog part 2, 4)                                                   | 16     | A returning reader sees what is left                            | + 30 CSS                          |
| U17 | Kept notes, on the device only, with an export as a Markdown list (#188)                                               | 16     | A reason to come back; the export fits readers who use Obsidian | About 1,000 script, loaded on use |
| U18 | "New since your last visit" on the home page (backlog part 2, 5)                                                       | 16     | A second visit differs from the first                           | About 600 script, home only       |
| U19 | Trails: a map of content read in order, with "3 of 12" and next (S4, PAGE-11)                                          | 17     | A path for a beginner; honest progress                          | + 200 HTML on a note of a trail   |
| U20 | Next in the collection: the next quote of the same person, the next movie of the same maker (backlog part 2, 11; #144) | 9      | Media and quotes stop being dead ends                           | + 150 HTML                        |
| U21 | A tile of "Browse by topic" leads to the map of the topic when there is one. This changes R153                         | 1, 11  | A curated entry in place of a list of a thousand notes          | 0                                 |
| U22 | Media library with covers and filters (S36, near #83)                                                                  | 4      | The largest part of the garden becomes pleasant to browse       | Its own page and budget           |
| U23 | A tolerant search of titles in the palette (#280)                                                                      | 7      | A typing error still finds its note                             | See #280                          |

### Won't, for now

| Id  | Not recommended                               | Reason                                                                                                                 |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| U24 | Points, badges, daily streaks                 | A garden is read by interest. A streak rewards the visit, not the reading, and punishes the absence                    |
| U25 | A popup on note pages                         | R151 keeps it on the home page, and the bar is enough                                                                  |
| U26 | Hover previews (S26)                          | No use on a phone, and spec v2 allows no script that listens for a hover (section 15.1.1). U10 gives most of the value |
| U27 | Popular notes from the raw page counts (#214) | The counts hold visits that look automated. Clean them first, or rank by links                                         |
| U28 | Comments and reactions                        | They need moderation, and the community exists for this                                                                |

## 5. Ideas of each aspect, ranked by impact against effort

Impact: 1 (low) to 5 (high), a judgment from the findings. Effort: S (one part of the page), M (several parts or a new rule), L (new data or a new page type).

| Aspect                | Rank 1     | Rank 2     | Rank 3     | Rank 4     | Rank 5     |
| --------------------- | ---------- | ---------- | ---------- | ---------- | ---------- |
| Navigation            | U8 (5, M)  | U7 (2, S)  | U14 (3, M) | U15 (3, M) | U21 (2, S) |
| Findability           | U4 (4, S)  | U10 (4, M) | U11 (4, M) | U23 (2, M) | U22 (4, L) |
| Serendipity           | U9 (4, S)  | U13 (3, S) | U12 (3, S) | U20 (3, M) |            |
| Ease of use           | U1 (5, S)  | U3 (4, S)  | U2 (5, M)  |            |            |
| Engagement            | U16 (2, S) | U19 (4, L) | U17 (3, M) | U18 (2, M) |            |
| Trust and first visit | U5 (5, S)  | U6 (4, S)  |            |            |            |

## 6. Rules and budgets that the picks touch

- U1 changes the page, not the vault. The rule has to say what counts as empty: a lone list marker does, an embed does not. The Markdown form for agents needs the same decision.
- U2 depends on the allow list of the property keys (#6): the box reads only keys that are public.
- U3 changes NEWS-01, U14 the header (NAV-01), U15 the phone menu (R154, R155), U21 changes R153. Each needs a decision row.
- U6 needs a look at the property first: a note that the author wrote with help must not get the line by mistake.
- Every note page stays inside R57 and R141. The Must list adds less than 1 KB to a media note, and U1 and U9 take bytes away.

## The One Thing

Build U1 first: leave out the empty headings. It is small, it removes bytes, spec v2 already asks for it on media notes, and it repairs the first impression of six pages in ten.
