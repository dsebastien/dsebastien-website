# Translation of the notes: a prototype

A prototype (issue 309). It translates published notes from English to French and from French to English with the batch service of a language model. It is not part of the build and nothing calls it.

## The format of a translated note

The translation of a note is the same Markdown text as its source (the cleaned note without its private properties), with only these differences. The check (`check.ts`) refuses every other difference.

1. **Properties.** The same keys in the same order with the same values, but for:
    - the value of `title`, `subtitle`, `description`, `tagline` and `excerpt`: it can be another text. It is never empty when the source has one, and never there when the source has none;
    - `language`: it has the language of the translation (`en` or `fr`). It is added as the last property when the source does not have it;
    - `title`: it is added (before `language`) when the source has no `title` property and no heading of level 1. Its value is then the translation of the name of the note.
2. **Blocks.** The same blocks in the same order and at the same depth: headings (same level), paragraphs, lists (same kind, same number of items at each level, same state of each task), tables (same rows, same columns), callouts (same type, same fold sign), quotes, code blocks, math blocks, HTML, rules, footnotes, comments. A paragraph has the same number of lines. No block is added and none is missing, but for one kind:
    - **the translation of a quote.** A quote of another person keeps its original text, unchanged. Its translation follows it as a callout of the type `translation`, with the title `Traduction` (in French) or `Translation` (in English), after one empty line: `> [!translation] Traduction`. It stands at the level of the quote. It can also be the last block of a list item whose whole text is a quote in quotation marks (indented into the item, with no empty line before it). It holds text only: no link, no embed, no code, no image. It has as many paragraphs as the quote, without the lines that only name the author.
    - A source can hold no callout of the type `translation`.
    - Which block quote is a quote of another person: a block quote that is not a callout (or a callout of the type `quote` or `cite`) when the type of the note is `quotes`, `own-quotes`, `expressions`, `book-notes`, `literature-notes`, `persons`, `poems` or `highlights`, or when its text starts with a quotation mark, or when one of its lines is a wikilink alone (with a name after it or not), or when it names an author at its end (`— Name`, or a last line that starts with a dash), or when it links to x.com, twitter.com or reddit.com. Every other block quote holds the words of the author of the note: it is translated in its place, as a paragraph, with no callout after it.
    - Which list item is a quote: an item under a heading whose text has the word `quote`, `quotes`, `citation` or `citations`, when its whole text is in quotation marks (with the name of the author or a source after it or not). Every other item in quotation marks is translated in its place.
    - A quote with no words, or that is already in the language of the translation, has no translation after it.
3. **Links.** In each block, the same targets the same number of times (the order can change inside one block: a sentence turns around). A target is never translated, its heading or block included: `[[Note#Heading]]` stays as it is (see "Anchors"). The text of a link can change, and a link with no text can get one: `[[Note]]` becomes `[[Note|texte]]`. In a table the bar of such a link is escaped: `[[Note\|texte]]`. The keyword of a link card (`LINK:`, `LINKS:`) and the title of a Markdown link (`[a](address "title")`) keep their bytes, and a link keeps a text.
4. **Embeds and images.** The same targets, sizes and order in each block. The alternative text of an image can change, in both forms: `![alt](address)` and `![[image.png|alt]]` (a size such as `300` is no alternative text and stays).
5. **Code.** Inline code, code blocks, math, raw HTML tags, comments (`%%…%%` and `<!-- … -->`), tags (`#tag`), block ids (`^id`), footnote references and names, addresses: the same bytes, the same number in each block. One exception: in a Mermaid block, the labels can change, never the nodes and the arrows.
6. **Marks of the text.** The same number of bold, italic, struck and highlighted parts in each block, and the same color sign of a colored highlight.
7. **Numbers.** In each block, the same numbers. Their signs can follow the language: `1,234.5` and `1 234,5`, `$20` and `20 $`, `3 PM` and `15 h` is not allowed (the number changes).
8. **Language.** The text is in the language of the translation. Names, titles of works, code and short pieces can stay as they are. A paragraph, a heading, an item or a cell with a sentence of the source language is refused, but for the original text of a quote.

A canvas is JSON. The same rules hold for the text of each text card (`text` of a node of the type `text`), and the label of a group and of an edge can change. Everything else is the same: nodes, ids, places, sizes, colors, files, addresses, order.

### Links with no text of their own

A line that is only links with no text (`- [[Note]]`) is not sent: there is nothing to translate in it. The page of the translation shows such a link with the translated title of its note, which the build knows. In a sentence, the model writes the text that the sentence needs (`[[Note|texte]]`).

### Anchors

The headings of a translation have the ids of the headings of the source, by their order: the page of the translation writes `id="key-ideas"` on "Idées clés". So `[[Note#Key ideas]]` and every address `…#key-ideas` work in both languages, and the switch of the language keeps the place in the page. This needs the same headings with the same levels in the same order, which the check makes sure of.

## The parts

| File                         | What it does                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `source.ts`, `language.ts`   | the public text of a published note, and the language in which it is written              |
| `marks.ts`                   | what the model must not change, taken out of a text and put back                          |
| `parts.ts`, `typography.ts`  | a note as numbered parts, and the way back; the French signs                              |
| `instructions.ts`            | the voice, the traps, the word list, the marks                                            |
| `request.ts`                 | the parts in requests, and the reading of an answer                                       |
| `whole.ts`                   | the other method, a whole note with marks, for the comparison only                        |
| `cache.ts`                   | the stored translations, which are the cache                                              |
| `service.ts`                 | the batch service behind a port, and the read of the key                                  |
| `batch.ts`                   | the plan, the price, the limit of a month, the sending, the collection, the end of a note |
| `check.ts` and `check-*.ts`  | the check of a translation                                                                |
| `translate.ts`, `compare.ts` | the command, and the side by side page                                                    |

A request holds one note, or several short ones together. A note of more than 24,000 characters goes in pieces: the first piece alone, then the others with the terms that the first one has, so that a term keeps its word. A name with a hash in quotation marks (`"#night"`) is written as `\\#night` in the translation: the fixed space of `« »` would make a tag of it.

Nothing is sent without `run --yes`. `plan` says what would be sent and its price, and reads no key.
