// The folding of the words of the search, in a module of its own: the palette
// and the graph page fold their queries with it at once, and the title index
// (`titles.ts`), with its matcher, loads only after (R57).

/**
 * The words of a text as the search compares them: without accents, in
 * small letters, cut at every character that is not a letter or a digit.
 */
export function foldedWords(text: string): string[] {
    return text
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word !== '')
}
