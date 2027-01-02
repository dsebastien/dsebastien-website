# Notes website

The public website of the author's notes, built from a private Obsidian vault, and the tool that publishes notes to it.

## Language

### Content

**Vault**:
The private Obsidian vault that holds all notes. The only source of content.

**Note type**:
The kind of a note in the vault (movie, quote, person, permanent note). It selects the layout and the properties that may be shown.
_Avoid_: category, template

**Attachment**:
A file that a note embeds: image, video, audio, PDF.
_Avoid_: asset, media file

**Image variant**:
A smaller copy of an image of a note, in a modern format, that a page offers so that a screen loads the size it needs. It is derived from its image: it is stored, kept and removed with it. Its generation says how it was made, so a new way of making them gives new addresses; when a variant is missing, the reader gets the image itself.
_Avoid_: thumbnail, rendition, variant (alone: a variant is also another form of a URL)

**Folder note**:
A note that has the name of its folder. It can be the home of that part of the site.

**Stub**:
A note with fewer than 5 words of text of the author, not counting its headings, embeds, code, math and diagrams: for example a media note with only the default status and no rating. A stub is never a related note.

**Cleaned note**:
The form of a note that can be published: the note without its private parts. Every output of the site derives from it.
_Avoid_: artifact, export

**Canvas**:
A `.canvas` file of the vault (JSON Canvas): cards, groups and the edges between them, at places on a plane. The author selects a canvas as a note, and the guards apply to it. It is no attachment. Its page shows its board and the list of its cards.
_Avoid_: whiteboard, map

**Card**:
One node of a canvas that holds a text (a text card), a note or a file of the vault (a file card), or an address (a link card). A group is no card: it is a frame with a label around cards, with an image behind it when its image can leave the vault as an attachment of the canvas (issue 179).
_Avoid_: node (the word of the file format), tile

**Cleaned canvas**:
The form of a canvas that can be published: only the parts and the keys of the file format that the tool knows, and a withheld card for each card whose note or file cannot be shown. It is the only form of a canvas that leaves the vault.
_Avoid_: export, filtered canvas

**Withheld card**:
A card of a canvas whose note is not published, or whose file is under a guard, missing, or a file that cannot be an attachment. It keeps its place, its size and its color, and nothing of the note or the file. The site shows it as a small quiet chip, "Not published", with its edges. The plan of the tool tells which cards of each canvas will be withheld; the site never does.
_Avoid_: hidden card, private card, placeholder

**Withdrawn key**:
The key of an attachment whose file came under a guard while a published entry still lists it. It is in `withdrawn.json` of the content store, and every deployment deletes it from the object storage (R78).

**Fixture vault**:
A small vault with invented notes only, made for tests.

**Fixture catalog**:
The list that says which feature or trap each file of the fixture vault serves.

### Publishing

**Published note**:
A note that is live on the site. Its `public_note` property states it, and only the publishing tool writes that property.
_Avoid_: public note as a wish of the author (the property is the state, not an intent)

**Candidate**:
A note that is not published and that no guard excludes. The author can select it for a publication.

**Publication**:
The act, started by the author in Obsidian, that brings selected changes to the content store. It is done at its push; the deploy that follows it makes the changes live.
_Avoid_: deploy, sync, upload. A publication is not a deploy: it is done at its push to the content store, and the deploy follows it.

**Deploy**:
One run of the deploy command of the site: the build of a release from the copy of the content store, then its deployment. The publishing tool starts it on the machine that publishes after each push of a publication, an unpublish or a takedown, and the author can start it again. A failed deploy never undoes a publication.

**Deploy progress**:
The steps of a deploy as the author sees them: the step that runs, its count (the pages of the build, the files of the upload), the time left and, for a step that takes much longer than usual, one plain line and a Stop. The script writes it as event lines, also into a progress file of the device, so that it survives a reload of Obsidian. The time left comes from the lengths of the steps of the last 5 deploys of the device (the deploy history). A Stop is always safe: the notes are already saved, and the site stays as it was; a step that cannot stop safely (the switch to the new version, a removal) is waited for. The deploy of a takedown stops as any deploy: the next deploy removes its pages again (issue 224).

**This publication**:
The panel at the top of the publication center: one row per ticked note with its state (waiting, saved, online, updated, removed), and under the rows the step that runs. It stays until the author closes it.

**Deploy report**:
What the tool says about the deploy of the site that follows the push of a publication, an unpublish or a takedown: the push, the build and the deploy apart, whether the new release is live and its URL, the warnings and the error. It is apart from the publication report: the publication is done at the push, and a failed deploy never undoes it. In the code, in the output of the command line program and in the MCP server, it is the object `deployment`.

**Vault statistics**:
The figures of the whole vault and of its published notes, in the file `stats.json`: the counts of notes and words, the note types, the folders, the tags, the topics and the activity. The publishing tool computes them in the background after each deploy and on the command "Update the stats now", and keeps the file in its folder of the vault until the next publication seals it into the content store (`stats.json` at its root). A note of a private note type gives no figure of its own. The stats page (`/-/stats`) shows them, and only them; a build whose content store has no `stats.json` has no stats page.
_Avoid_: stats note (the vault note that a template wrote before)

**Publication queue**:
The list of new, changed and removed notes that wait for a publication.

**Skip**:
To leave a change in the publication queue without publishing it. The live version stays. A plan names such a note in its paths to hold.

**Technical update**:
An update of a published note that the author did not edit: the cleaning step has a new version, or a link of the note leads to another note. It does not move the dates of the note. A published canvas is one too when a card of it is shown or withheld now and was not at its last publication: the note or the canvas of the card was published, unpublished or came under a guard.

**Fingerprint**:
The hash of the text of a note without the properties that change with no edit of the author, by default `created` and `updated` (in any letter case). The fingerprint of a canvas is the hash of its bytes: it has no properties. The manifest keeps the fingerprints of the last texts that were published for a note or a canvas.
_Avoid_: source hash (the hash of the whole source)

**Older than the published version**:
A changed note whose fingerprint is the fingerprint of an earlier text that was published for it, never the current one: another device published a newer text. A note whose only change is in `created` or `updated` is no change. It waits until the author ticks it: an agent never publishes it.
_Avoid_: stale note, outdated note

**Change of a note**:
What differs between the published text of a note and its text in the vault, without the properties that the fingerprint leaves out: the properties that were added, removed or changed, and the lines of the text that were added or removed.
_Avoid_: diff, delta

**Publication plan**:
The exact list of what one publication will do: the notes to publish, to update and to remove. The author reviews it before the publication.
_Avoid_: dry run (the act that gives a publication plan)

**Publication report**:
The result of a publication, shown to the author: what is live, what failed, and the warnings. It is in the Log tab, in the group of its action, with its time and a title (R178, R181). After a run, the Publish tab keeps one plain line with the counts and a link to it, until the next check.

**Not published**:
The lines of a publication report for the ticked notes that it left out, each with one plain reason and what to do. A note that Obsidian has not finished reading after 1 minute is left out with the action "try again": its tick stays (an agent has none), a move waits whole, the rest of the selection is published, and removals and forced removals of other notes go on (R177).

**Log history**:
The Log tab of the publication center: one group per action that the author or an agent started on this device (a publication, a takedown, a deploy, a check, a change of a setting), newest first, each with its title, its time, its report and its lines. What runs inside an action stays in its group; what the center does by itself has none. It is kept on the device only, with a limit of groups that the author sets; he can remove one group or clear the log (issue 245, R181).
_Avoid_: run log (the flat list of lines that it replaces)

**Publication center**:
The view of the plugin where the author reviews the publication queue, ticks what goes live and what leaves the site, and starts one publication for all of it (issue 224). It has tabs: **Publish** (the main tab, open by default: the lists, the Publish button, the status of a run in progress and one line with the counts of the settings), **Log** (the log history, newest first) and **Settings** (the settings of the content store), in that order (issues 242 and 243).

**Filter chip**:
A filter of the lists of the publication center, above the list: a note type, a tag, or a property with an optional value (issue 248). Chips of different kinds must all match, several chips of one kind match any of them, and a tag chip also matches the nested tags. They live with the view, as the path and folder filters do: they stay while the center is open, and are empty when it is closed and opened again, and after a restart.

**Check**:
The read of the vault and of the copy of the content store that fills the lists of the publication center. It tests its prerequisites first (the settings of the device, the Obsidian Starter Kit, the folder of the attachment storage), so a missing one stops it before the vault is read. It checks the copy one time before it reads a file of the copy: it asks the content store for the commit of its branch, and fetches only when that commit is not the one that the copy knows. It asks the Obsidian Starter Kit only for the published notes whose text changed since the last check, or for every published note when the matching rules changed. While it runs, the publication center shows its step, its count when the step has one, and the time since its start, also when the view opens again. A second request of a check while one runs joins it and gets its result.
_Avoid_: scan (the part of a check that reads the notes), refresh (the button that asks for a check)

**Unpublish**:
To remove a published note from the site through a normal publication.

**Takedown**:
The immediate and complete removal of a published or unpublished note and of everything derived from it, with no plan. Its addresses (its path and its former paths) answer 410: the content store keeps a gone entry of the note, its paths only (issue 224). Its push removes the rest of the note from the content store; the deploy with `--takedown` that follows completes it on the site and in the object storage. Until a release that holds it is live, a marker keeps the takedown waiting, and every deploy runs with `--takedown`. In the publication center, the author ticks it on the row of a published note ("Remove from the site"), and the click on Publish does it in the same run as the additions and the updates (a removal, ADR 0014).
_Avoid_: unpublish (which keeps the published version for a later publication)

**Forced removal**:
The removal of a published note that came under a guard. Every publication does it, whatever the author selects, and it removes everything, its entry too, so its addresses answer 404.

**Content store**:
The private snapshot of everything that is published: cleaned notes, attachments and the manifest, and the redirect list. The site is built from it.
_Avoid_: export, public repository

**Attachment storage**:
The storage that holds the attachments of the published notes, addressed by content hash. It is not part of the content store. On a host it is an object storage (a store of files by name, with no folder); on a device and in the tests, a folder.
_Avoid_: bucket, media store

**Removed attachment**:
An attachment that a publication takes off the site because no published note uses it any more after it: no published entry lists its key or its path. The plan lists each one with its last vault path, and the report says the same (`attachmentsRemoved`, issue 135). A file whose path stays with new bytes is an update, not a removed attachment. The cleanup stays automatic: the list asks nothing.

**Manifest**:
The record of each published note: identity, path, former paths, dates and state.

**Rename journal**:
The record of the renames and moves of notes that Obsidian reported on one device. Each device has its own, and it travels with the vault.
The record of the renames and moves of notes and canvases that Obsidian reported on one device. Each device has its own, and it travels with the vault. Its lines also move the entries of the list of ignored vault paths, so a renamed canvas stays under its guard.
**Move**:
The change of the path of a published note that a rename journal or a pairing gives. The note keeps its identity, and its old path becomes a former path.

**Former path**:
A path that a note had before a move, with the time of that move. While the note is published, its address leads to the note, or to the note that had it last when several notes had it; when the note is unpublished, its address is gone too.

**Pairing**:
A missing published note and a candidate that the author confirms as one note that moved without a line in a rename journal.

**Read marker**:
The record in the content store of how many lines of each rename journal the publications read, so that each line is applied one time.

**Run journal**:
The record that a publication writes on its device before its first write into the copy of the content store. When the run stops halfway, the next run reads it to put the copy back.
_Avoid_: rename journal (another record)

**Lock of the device**:
The mark that a publication runs on a device. One publication at a time per device; between devices, the refused push is the lock.

**Stored state of a check**:
What a device keeps of its last check that succeeded, outside the vault and outside the content of the store: a file record for each file that the check looked at, the note type of each published note with the text that it had and the matching rules that gave it, the manifest of the commit of the copy that it checked, and the last known lists. A check reads a file again only when its size, its times of change or its file number differ from its file record. A full check starts with none. The command line program keeps none.
_Avoid_: fingerprint (the hash of R108), cache, index

**Matching rules**:
What the Obsidian Starter Kit reads, beside the path and the properties of a note, to give its note type: its note types with their mappings, in their order, and the version of its plugin. The stored state of a check keeps the note types with a copy of them (a hash), so a change of the rules makes the next check ask every published note again.

**File record**:
One entry of the stored state of a check: the size, the times of change and the file number of a file of the vault, and what the check derived from its bytes (the hashes and the facts that the queue and the guards read).
_Avoid_: fingerprint

**Index of facts**:
What the plugin keeps of each note of the vault between two checks, outside the vault and outside the content of the store: its file record (its size, its times of change and its file number), the facts of its text (the hash of its text, the state property, the ignore property, the names of its links); the note type of each published note for its text; the bytes of each canvas; and the file records of the files that a check looked at. A check fills it, and the events of Obsidian (an edit, a new note, a rename, a delete) keep it up to date. A new build of the plugin starts with none. The click on Publish reads the ticked notes, and takes the facts and the guards of every other note from it, with no read of the disk, but for a published note whose size or time in Obsidian differs from the disk, which it reads too: an event that Obsidian drops does not hide a guard (issue 246, business rule 4), except for a published note renamed under a deny list folder with no event (a delete until a check, rule 19) and an edit with the same size within 2 s of the time that Obsidian holds (seen at the next check). It reads a canvas only when it is ticked or the file tree of Obsidian says that it changed (issue 232).
_Avoid_: cache, stored state (the file records of one check)

**Last known lists**:
The four lists of the last check that succeeded on a device, from its stored state. The view shows them, marked with their time, while a new check runs. Nothing is published from them.

**Missing from this vault**:
A published note whose file this device does not have, and that no guard excludes. It is never selected by default.

**Seal**:
The mark that the publishing tool puts on each of its commits in the content store, with a key that only the vaults of the author hold. The tool trusts the state of the content store only when a seal covers it; another state waits for a confirmation of the author.
_Avoid_: signature, checksum

**Deny list**:
The vault folders whose notes can never be published. It lives in the configuration of the publishing tool.
_Avoid_: block list, ignore list, excluded folders

**Name pattern**:
A glob of the list `namePatterns` of the configuration of the content store (R175) that guards the name of a note or of a canvas, in any folder. It reads the file name without its folder and without `.md` (`.canvas`): `*` stands for any characters, `?` for one character, nothing else, in the exact letter case, the pattern and the name in the composed Unicode form first. A note or a canvas whose name it matches is never published, and a published one leaves at the next publication. It is a guard. The edits `pattern` (add) and `unpattern` (remove, always a proposal) change the list.
_Avoid_: name filter, wildcard rule, regular expression

**Noindex folder**:
A vault folder of the list `noindexFolders` of the configuration of the content store (R103). Its notes are published, but their pages say `noindex` and they leave the sitemaps, as a note with `publish_noindex: true`. It is not a guard: it excludes no note from publication. The edits `noindex` and `index` change the list (R114).
_Avoid_: hidden folder, excluded folder

**Home topics**:
The tags of the list `homeTopics` of the configuration of the content store (R153), in their order: the topics that the home page shows, each in words (the name of the published map of content with the same words, else the tag, R219) with its number of published notes and a link to its tag page. The author sets them in the Settings tab of the publication center. A tag is written as the vault writes it, without `#`. It is not a guard. The edits `topic` (add at the end), `untopic` (remove) and `raise` (move one place up) change the list. With no list, the home page shows its automatic topics, the maps of content that most notes link to.
_Avoid_: featured tags, pinned topics, home tags

**Content class**:
Who wrote the text of a page and who may reuse it (R179, R182): own text, the content of other people (the third-party class), or text of the author that is all rights reserved (product documentation, transcripts). A note of a note type on the list `thirdPartyNoteTypes` of the configuration of the content store is third-party; a note of a note type on the list `allRightsReservedNoteTypes` is all rights reserved, unless the first list names the type too: a note type is in one class, and the content of other people wins. Every other note, a note with no type, a generated page and a canvas is own text. The class decides the `Content-Signal` header of the page and of its Markdown form: `ai-train=yes` for own text and `ai-train=no` for the two other classes. It also decides the license in the header block and the license line of a note page (issue 274). Every attached file says `ai-train=no`. The author sets the types in the cards "Content of other people" and "All rights reserved" of the Settings tab.
_Avoid_: license class, copyright class

**Excluded note type**:
A note type on the list `excludedNoteTypes` of the configuration of the content store (R176), by its canonical name, such as `permanent-notes`. A note of that type is never published, as a note of the deny list is. The type is the one that the Starter Kit gives the note at the check, so a note that changes its type comes under the guard, or leaves it, at the next check. A note with no type is not under it, and a listed name that the Starter Kit no longer knows guards nothing. The author ticks and unticks the types in the card Note types of the Settings tab; the edits `type` (add) and `untype` (remove, always a proposal) change the list.
_Avoid_: blocked type, hidden type

**Guard**:
A rule that says that a note or a canvas can never be published, whatever the author selects. There are five: the deny list, the name patterns, the ignore property, the list of excluded note types, and the list of ignored vault paths in the configuration of the content store, for a file that has no properties, such as a canvas.

**Ignore property**:
A property on a note that says that the publishing tool must never publish that note.

**Privacy gate**:
A set of automatic checks on the content of a note before it can be published. An idea for later: the first version has guards only.

**Parity rule**:
The rule that the two implementations of the publishing logic give the same result for the same vault.

**Canonical form**:
The exact written form of the output of the publishing logic, byte for byte. The parity rule compares outputs in that form.

**Random parity test**:
The check of the parity rule on cases that a seed makes: a small vault, a deny list and steps of the author, of the plugin and of another device. The same seed gives the same case again, and a case can join the shared cases.

### Site

**Canonical URL**:
The one URL under which a note is served. Every other form redirects to it.

**Markdown form**:
The cleaned note of a published note, the text that the build makes of a shown canvas (its cards, groups and edges), or the text that the build makes of the home page (its links), as the site gives it as Markdown: at its Markdown path, and at the address of its page for a request whose `Accept` header prefers Markdown (Markdown on request). The Markdown form of a note and of a canvas starts with its header block. The other generated pages have no Markdown form.
_Avoid_: raw view, source view

**Header block**:
The YAML front matter at the start of the Markdown form of a note or a canvas (AGENT-02, issue 274): the facts of the site under the one key `note` (the title, the canonical URL, the author, the note type, the license and the content class), then the properties of the note as they are. A property `note` of the note keeps its value under `note_property` (or the first free name after it). The dates are the `created` and `updated` properties of the note.
_Avoid_: metadata header, site header

**Download form**:
The Markdown form of a note as a file to save: its Markdown path with the query `download`, which gives the same bytes, header block included, with a file name.
_Avoid_: export, raw download

**License line**:
The line of the footer that says the license of the text of a page (LIC-05, issue 274). On a note page it follows the content class of the note: "Text under CC BY-NC-SA 4.0" with a link to the license for own text, "This note is about the work of other people: no license from the author." for the third-party class, "All rights reserved." for the third class. The copyright of the author comes first, except on a page of the third-party class. Every other page keeps the line of the site.
_Avoid_: license badge, copyright notice

**Original**:
The URL that a page names to search engines as the one to rank. For a note that also exists on the main site, the original is the post there.
_Avoid_: canonical URL (that is the address of a note on this site)

**Post URL**:
The address of the post on the main site of a note that also exists there: its property `public_ghost_blog_news_url`, which the Ghost Publish plugin writes into every note that it posted, else, for an article, a newsletter or a news post, its property `url`. The tool verifies it at each publication of the note; only a verified post URL becomes the original of the note.
_Avoid_: main site URL, Ghost URL

**Main site**:
The website of the author on his main domain. It is not part of this project.
_Avoid_: blog, Ghost site

**Resolver**:
The function that turns a requested path into a canonical URL, a redirect, "gone", or "not found".

**Gone page**:
The page of the answer 410. Every address of a note that the author unpublished or removed leads to it, unless a published note has the address. It shows nothing of the note.
_Avoid_: 404 for an unpublished or removed note (only a forced removal gives a 404)

**Server error page**:
The page of the answer 500. One file with no script, which shows also when another file of the release is missing.

**Offline page**:
The page that a reader with no network gets for a page that the device does not keep. It lists the notes that the device keeps, and it is never an error page of the browser.

**Kept copy**:
A note page that the device of a reader keeps, so that it opens with no network: only a page that the reader opened, among the last ones, with its images. The device drops it when the site answers that the page is gone, missing or moved: at a visit, and after each release that changes the published notes.
_Avoid_: cached page, offline copy, precache

**Installed site**:
The site that a reader added to a home screen or a desktop as an app. The site offers it only where the browser can do it.
_Avoid_: install banner

**Release**:
The output of one build as the host serves it: the pages, the Markdown forms, the resolver map and the code, which go live together in one switch.

**Deployment**:
The act that puts a release on the host, after a publication, on the machine that publishes. It also brings the attachments of the release to the attachment storage and removes the ones that no published note uses, which covers the files of a takedown.
_Avoid_: publication (that is the act of the author, which a deployment follows)

**Deployment record**:
The small public file of a release that says which revision of the content store and of the code is live, and when it was built. It also names the release that it replaced, and says when the release moved the host to another content store.

**Revert**:
The act that makes the release before the live one live again.
_Avoid_: unpublish, takedown (those remove notes)

**Resolver map**:
What the build writes for the resolver: which canonical path leads to which page, which addresses are gone, and which old addresses lead where (the redirect list).

**Redirect list**:
The list of the old addresses of the current site that no other rule finds, with what each one leads to: a note, a page, "gone", or, for an old folder, the hub of its section. It is private, in the content store.
_Avoid_: redirect table

**Prefix rule**:
A row of the redirect list that leads every other path under an old folder to one page.

**Pending row**:
A row of the redirect list that waits for a decision of the author: a target, or "gone".

**URL parity test**:
The check that every known URL of the current site answers on a host as expected: a page, one redirect to a page, "gone" or "not found", with paths compared decoded. Not the parity of the two publishing implementations.

**Alias**:
Another name of a note, from its `aliases` property. A URL with the alias leads to the note.

**Folded form**:
A text in the composed Unicode form, then in small letters. Two texts with one folded form are one URL.

**Reserved root name**:
A name that the site answers at its root itself (`robots.txt`, a sitemap, `-`), or keeps for the translations (`fr`, `en`). No note may take one.

**Obsidian path**:
The path that Obsidian gives a file of the disk: a no-break space becomes a space, a run of slashes and backslashes one slash, the slashes at the ends go, and the name takes the composed Unicode form. A note whose vault path is not its Obsidian path is never published.

**Obsidian twin**:
A file whose Obsidian path is the Obsidian path of another file of the vault: a note, an attachment, or a file of a folder of the deny list. A plan never publishes a new Obsidian twin, and no move takes a note to one. Not the same as the twin of a translated note.

**URL contract**:
The rules that say which URL each note has and which other URLs lead to it.

**Generated page**:
A page that the site makes from many notes and that is not a note: home, type hub, tag page, search, graph.

**View of a list**:
How a list page (a type hub, a tag page, a recent list, the notes with no type) shows its notes: as cards in a grid, the default, or as a list, one note per line. The reader chooses it, and the choice holds on every list page.
_Avoid_: layout, display mode (the mode is dark or light)

**Reserved prefix**:
The path prefix under which every generated page lives, so that a generated page can never collide with a note.

**Backlink**:
A published note that links to a note. The page of the note names it, with the sentence around its link, or with its note type when the link stands alone.

**Related note**:
A published note that the page of a note names after its text, so that the reader can go on: a note that links to it or that it links to, a note with a rare tag in common, or a note linked from the same notes or that links to the same notes. Each says why it is there.
_Avoid_: similar note, recommendation

**Part of**:
The maps of content that hold a note: their text links to it. The page of the note names three of them at most, under its title.
_Avoid_: parent, category

**In short**:
The description that the author wrote for a note, as the page of the note shows it under its title. It does not show when the title or the text already says it.
_Avoid_: summary, abstract

**Read next**:
The one note that the page of a note offers right after its text: the next note of its collection, when it has one, else the strongest related note that is not a map of content or a folder note. When two related notes are as strong as each other, there is none.

**Collection**:
The published notes of one note type with the same maker, in the order of their dates, then of their titles: the movies of a director, the quotes of a person. A maker with one note has none.
_Avoid_: series, set

**Maker**:
Who made the work of a note: the director of a movie, the designer of a board game, the developer of a video game, the studio of an anime, the author of a book, the person that a quote links to.
_Avoid_: creator

**Link index**:
What the build knows about the links between the published notes: for a note, where its links lead, and its backlinks.

**Properties panel**:
The folding block of a note page that shows the properties of the note.

**Private property**:
A property of a note that is in no output of the site: not its name, not its value, not what it links to. The text of the note stays as it is: a table or a list in it can still show such a value. The vault and the content store keep it. The author sets the list in the configuration of the content store; it starts with `lent_to` and `pledged_via`. The card of the publication center that shows and changes the list has the plain title "Hidden properties".
_Avoid_: hidden property outside that card (the property is not on the page and hidden, it is not there), ignore property (that one keeps the whole note from the site)

**Outline**:
The list of the headings of a note on its page, each one a link to its heading.

**Section link**:
The small link icon at the end of a heading of a note on its page: a link to that heading, whose address a click also copies.
_Avoid_: anchor, permalink

**Note header**:
The band at the top of a note page: the breadcrumb, the title, the dates and the action icons. On a phone its first line holds only Share and More.
_Avoid_: title band (the name of the style, not of the part)

**Share menu**:
The small menu that the Share button of the note header opens: X, LinkedIn, Bluesky, Facebook and Copy link. On a device with a share sheet, the button opens that sheet of the system instead.
_Avoid_: social buttons, share widget, share links

**More sheet**:
The sheet at the bottom of a phone screen that the More button of the note header opens, with every action of the note and its label.
_Avoid_: overflow menu

**Type hub**:
The generated page that lists all published notes of one note type.

**Most linked**:
The twelve notes of a long type hub or tag page that the most published notes link to, at its start. Absent when their numbers of links do not tell them apart.
_Avoid_: best notes, popular notes (popular is about visits)

**First letters**:
The bar of the letters A to Z, then "Other", of a long type hub or tag page: each letter leads to its first note.

**Type label**:
The name of a note type on the site: a singular one for the badge and the title of a note page, a plural one for its type hub.

**Type family**:
A group of note types whose badges share one color: knowledge notes, my own work, reading, screen and games, music, people, and others for every type that no family names.

**Library**:
The generated page that lists the type hubs of the media types (movies, games, shows).

**Type index**:
The generated page that lists every note type with its number of notes, each leading to its type hub, and the hub of the canvases. The parent of the type hubs.

**Hub of the canvases**:
The generated page that lists every published canvas, as a type hub lists the notes of a type.

**Tag index**:
The generated pages that list every tag by its first letter, each with its number of notes and a link to its tag page, under a bar of the letters A to Z. The parent of the tag pages.

**Recent page**:
The generated page with the newest notes of the two recent lists, each with a link to the whole list. The parent of the recent lists.

**Global graph**:
The generated page that draws every published note as a node and every link between two published notes as an edge, at places that the build computes. The notes that belong together sit in one cluster. The reader zooms, pans, filters it by type family and folder, searches a note in it, lights the neighborhood of a node and shows it full screen. The size of a node follows its number of neighbors.
_Avoid_: graph view, network

**Local graph**:
The picture of a note and its neighbors on the note page, in the right rail or in a sheet on a phone, with the list of the neighbors as links. The reader zooms and pans it, lights the neighborhood of a node and shows it full screen, as the global graph.

**Neighbor**:
A published note that a note links to, or that links to it: one hop in the link index.

**Neighborhood**:
A node of a graph with its edges and its neighbors: what a pointer over the node, a tap on it or the focus of its entry in a list lights, while the rest of the graph dims.

**Cluster**:
A group of notes of the global graph that link more to each other than to the rest, which the build finds from the links. The global graph draws each cluster in a disc of its own, named after its member with the most links inside it; the notes with few links share one cluster.
_Avoid_: community, group, island

**Graph data file**:
The file of the global graph that the build writes: the nodes with their places, their types and folders, their titles, the edges, and the clusters with their discs.

**Folder tree**:
The generated page that shows the folders of the published notes as a tree, each with its number of notes. The reader opens a folder to see its folders and its notes, filters the tree by words, and opens a note. A folder that holds no published note is not in it.
_Avoid_: file explorer, sidebar

**Folder tree data file**:
The file of the folder tree that the build writes: the folders of the published notes with their counts, and the title of each note. The page loads it when it runs.

**Title index**:
The index of the search that holds the display titles and the aliases of the published notes. It answers before the full text loads.

**Full-text index**:
The index of the search that holds the text of the published notes.

**Command palette**:
The dialog that the search control of the header, `/` and `Ctrl+K` open on any page: the search first, then the commands.
_Avoid_: search panel, quick switcher

**Command**:
An action of the command palette, such as going to the home page, switching the mode or choosing a theme. The command registry lists them.

**Link card**:
A link that shows as a card with the title, the source and a small image of its target.
_Avoid_: bookmark, embed

**Board**:
The drawing of a canvas on its page and in an embed: its groups, edges and cards at their places, which the reader can zoom and move. With no script it shows the whole canvas from far, with the title of each card; the list of the cards, the other form of the page, holds every text.
_Avoid_: canvas (that is the file), viewer

**Store catalog**:
The list of products that the store publishes for other sites. Ads and the buy box read it.

**Ad**:
A promotion of one of the author's own products or resources on a page.
_Avoid_: CTA, banner

**Newsletter bar**:
The signup form of the newsletter of the author, fixed to the bottom of the screen of a note page while the reader is in the note.
_Avoid_: popup, banner

**Subscribe block**:
The signup form of the newsletter of the author on the home page, under the search of the hero (from 1024 px, in a right column of the hero), with a link to the Knowii community of the store.
_Avoid_: banner, CTA

**Exit popup**:
A dialog with the content of the subscribe block that the home page shows a reader with a mouse once, when the mouse leaves the page toward the top.
_Avoid_: modal, overlay, exit intent

**Page view**:
The event that a page sends to the analytics when a reader opens it. The "not found" page sends its own as `/404`.

**Deploy target**:
The private settings of one host: its names, whether it is a preview, and its analytics. A deployment reads them.
_Avoid_: environment

**Offer map**:
The list, set by hand by the author, that says which product and which free resource an ad shows for a topic.

**Buy box**:
The block at the top of a note about a product, with its name, its price and a button.

**Curated list**:
A list page with an intro of the author, made to be found by search engines.
_Avoid_: tag page, type hub (those are generated without an intro)

**Theme**:
A named set of visual values (colors, fonts, shapes). Each theme has a light and a dark mode.
_Avoid_: mode (light and dark are modes of a theme)

**Appearance panel**:
The small panel that the Appearance button of the header opens, at every width, with the theme and the mode, and the item that installs the site when the browser can (R219).
_Avoid_: settings, theme menu

**Random note**:
A published note that the site picks by chance when a reader asks for one: a note with enough text to read, never one that search engines must not index, never a canvas, and never the page of the reader (R219).

**Site menu**:
The panel that the menu button of the header opens on a phone: the pages of the site (the maps of content, the note types, the tags, the recent notes, the page about the author), then the folder tree. On a wider screen the words of the header and the Folders button do its work (R219).
_Avoid_: folder drawer (the folders alone), navigation drawer

**Motion**:
The animations of the site and of its graphs, for a reader who accepts motion: the moves between two pages, the parts that open, the change of the theme or the mode, and the camera of a graph. A reader who asks for less motion gets none.
_Avoid_: effects, transitions (a view transition is one way of the motion)

**Late style sheet**:
The style sheet of the motion, which a page loads after its first picture, apart from the style sheet of the page, so that it costs nothing before the page shows.
_Avoid_: second CSS file, animation CSS

**Reader mode**:
A state of a note page that keeps only the site header, the title, the dates, the text with its images, the outline and the related content ("Part of", "In short", the canvases of a folder note, "Read next", the related notes, the backlinks), in the font, size, line height and column width that the reader set. The reader turns it on and off; it holds on every note page.
_Avoid_: focus mode, reading view

**Agent**:
A program that reads or uses the site for a person: crawler, AI assistant, coding agent.
_Avoid_: bot

**Index for agents**:
A text file of the build for agents (issue 10, R110): `llms.txt` at the root, which names the site and its entry points, and one file per note type under `/-/llms/`, with the title, the Markdown URL, the description and the date of each published note, and the original on the main site of a note that has one. It holds no text of a note.
_Avoid_: full-text file, topic pack (those are bulk outputs, R16)

**Search for agents**:
The endpoint `/.well-known/search?q=<query>` (issue 218, R144): it answers Markdown, with links to the notes whose title or alias matches the query, at most 20, ranked as the title results of the search page. It has a rate limit per client address. It reads no full text.
_Avoid_: agent search page, search API

**Switch gate**:
The conditions that must be true before the notes domain moves to the new site.
