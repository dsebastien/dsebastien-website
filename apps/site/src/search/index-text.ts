// What the full-text index reads of a built page, past its marks (issue 275,
// R192). Pagefind joins the letters and the digits of a web address or of the
// path of a file into one long word, which no reader types: those words filled
// the largest chunks of the index. So they leave the HTML that the index reads,
// not the page that the reader sees:
//
// - a web address written as text, in a property, in the text or in a code
//   block (the label of a link stays, and a link keeps working);
// - a value of a property that is the path of a file;
// - the images: Pagefind keeps the address and the alternative text of the
//   first image of a page as metadata, and its search reads the metadata.

/** A comment, a script or a style as one piece, or a tag (a quoted value can hold `>`). */
const MARKUP =
    /(<!--[\s\S]*?-->|<(?:script|style)\b[\s\S]*?<\/(?:script|style)>|<[a-z/!](?:"[^"]*"|'[^']*'|[^'">])*>)/giu

/** A web address in a text, to the next space; the punctuation that ends it stays. */
const ADDRESS = /\b(?:https?|ftp|file|obsidian):\/\/\S*[^\s.,;:!?)\]}>'"]/giu

/** A text that is the path of a file, as a whole: a folder or more, then a file of an attachment. */
const FILE_PATH =
    /^[^<>:\n]*\/[^<>:/\n]+\.(?:3gp|avif|bmp|canvas|flac|gif|jpe?g|m4a|mkv|mov|mp3|mp4|ogg|ogv|pdf|png|svg|wav|webm|webp|zip)$/iu

/** The path of an attachment that a link with no label shows: the name of a file. */
const FILE_NAME =
    /^[^\n]*\.(?:3gp|avif|bmp|flac|gif|jpe?g|m4a|mkv|mov|mp3|mp4|ogg|ogv|pdf|png|svg|wav|webm|webp|zip)$/iu

/** The start of an element of a property value that the index reads (`Properties.astro`). */
const PROPERTY_START = /^<dd\b[^>]*\bdata-pagefind-body\b/iu

/** The HTML of a page as the full-text index reads it. */
export function indexedHtml(html: string): string {
    let inProperty = false
    let attachmentLink = false
    // The odd pieces are the markup, the even ones the texts between them.
    return html
        .split(MARKUP)
        .map((piece, index) => {
            if (index % 2 === 1) {
                if (PROPERTY_START.test(piece)) inProperty = true
                else if (/^<\/dd>/iu.test(piece)) inProperty = false
                attachmentLink = inProperty && /^<a\b[^>]*\bhref="\/-\/attachments\//iu.test(piece)
                return piece.replace(/^<img\b/iu, '<img data-pagefind-ignore="all"')
            }
            const text = piece.trim()
            if (inProperty && (FILE_PATH.test(text) || (attachmentLink && FILE_NAME.test(text)))) {
                return ''
            }
            return piece.replace(ADDRESS, '')
        })
        .join('')
}
