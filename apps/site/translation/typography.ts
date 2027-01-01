const SPACE = '\u00A0'

/**
 * The signs of a French text, as the author writes them: a fixed space in
 * `« »` and before `: ; ? !`, a straight apostrophe, a fixed space in a large
 * number and before `%` and a currency. The model forgets one in a few
 * hundred: a rule never does. The marks (`<a1>`) are signs like the others.
 *
 * @param source the text before its translation: a title or a label that stays
 *     in English keeps its signs (`Show Your Work!`)
 */
export function frenchSigns(text: string, source = ''): string {
    return guillemets(text)
        .replace(/[\u2019\u2018]/gu, "'")
        .replace(/[ \u00A0\u202F]+/gu, (spaces) =>
            spaces.length > 1 ? spaces : spaces === ' ' ? ' ' : SPACE
        )
        .replace(/«[ \u00A0]*/gu, `«${SPACE}`)
        .replace(/[ \u00A0]*»/gu, `${SPACE}»`)
        .replace(/ ([:;?!])(?=[\s?!»)"*_<\]]|$)/gu, `${SPACE}$1`)
        .replace(/([\p{L}\p{N})»"])([;?!])(?=[\s?!»)"*_<\]]|$)/gu, `$1${SPACE}$2`)
        .replace(/([\p{L}\p{N})»"*_>])(:)(?=\s|$|[*_]{1,2}\s)/gu, `$1${SPACE}$2`)
        .replace(/(\d) (?=\d{3}(?!\d))/gu, `$1${SPACE}`)
        .replace(/(\d) ?(?=[%€$£](?!\w))/gu, `$1${SPACE}`)
        .replace(
            /([^\s<>«»]+ [^\s<>«»]+)\u00A0([:;?!])( \p{L}+)?/gu,
            (whole, words: string, sign: string, after: string | undefined) => {
                const next = after ?? ''
                // `MathJax 4.1.3:` is a name and the sign of the sentence. A colon is a part of a
                // name only when the name goes on after it: `Set status: Done`.
                const name = `${words}${sign}${sign === ':' ? next : ''}`
                const isName = source.includes(name) && (sign !== ':' || next !== '')
                return isName ? `${words}${sign}${next}` : whole
            }
        )
}

/** Straight quotation marks in pairs become `« »`. Inside of `« »` they stay: they are the second level. */
function guillemets(text: string): string {
    if (/[«»]/u.test(text)) return text
    const straight = text.replace(/[“”]/gu, '"')
    const count = straight.split('"').length - 1
    if (count === 0 || count % 2 === 1) return text
    let isOpen = false
    return straight.replace(/"/gu, () => {
        isOpen = !isOpen
        return isOpen ? '«' : '»'
    })
}
