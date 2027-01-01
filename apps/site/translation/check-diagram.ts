// The form of a Mermaid diagram without its labels (point 5 of the contract):
// the labels can change, never the nodes and the arrows. Each line keeps its
// indentation, its words and its signs, and each label becomes one mark.

const LABEL = '•'

/** The label of a text with something in it. */
function mark(text: string): string {
    return text.trim() === '' ? text : LABEL
}

/** A line of a flow chart: the texts in brackets, between quotes, between bars and on an arrow. */
function flowLine(line: string): string {
    const title = /^(\s*subgraph\s+)(.*)$/u.exec(line)
    if (title !== null) {
        const [, start = '', rest = ''] = title
        const named = /^([^\s[\]"]+)\s*\[(.*)\]\s*$/u.exec(rest)
        if (named !== null) return `${start}${named[1] ?? ''}[${LABEL}]`
        // A title of several words names nothing else in the diagram.
        return /^"|\s/u.test(rest.trim()) ? `${start}${LABEL}` : line
    }
    if (/^\s*(?:style|classDef|class|linkStyle|click|direction|%%|graph|flowchart)\b/u.test(line)) {
        return line
    }
    return line
        .replaceAll(/"[^"]*"/gu, `"${LABEL}"`)
        .replaceAll(/\|([^|]*)\|/gu, (_, text: string) => `|${mark(text)}|`)
        .replaceAll(
            /(\[\[|\[\(|\[\/|\[\\|\[|\(\(\(|\(\(|\(\[|\(|\{\{|\{|(?<=\w)>)(.*?)(\]\]|\)\]|\/\]|\\\]|\]\)|\]|\)\)\)|\)\)|\)|\}\}|\})(?=\s|$|[-=.<~&;:]|:::)/gu,
            (_, open: string, text: string, close: string) => `${open}${mark(text)}${close}`
        )
        .replaceAll(
            /(\s(?:--|==|-\.))\s+([^-=.|>\s][^|>]*?)\s+(-->|---|==>|===|\.->|-\.-)/gu,
            (_, open: string, _text: string, close: string) => `${open} ${LABEL} ${close}`
        )
}

const BLOCK_WORD =
    /^(\s*(?:loop|alt|else|opt|par|and|critical|option|break|title|section|accTitle|accDescr):?)(?:\s+(.*))?$/u

/** A line of a sequence, a state, a class or an entity diagram, and of a journey: the text after the colon. */
function messageLine(line: string): string {
    const word = BLOCK_WORD.exec(line)
    if (word !== null) return word[2] === undefined ? line : `${word[1] ?? ''} ${LABEL}`
    const named = /^(\s*(?:participant|actor)\s+\S+\s+as\s+)(.*)$/u.exec(line)
    if (named !== null) return `${named[1] ?? ''}${LABEL}`
    const quoted = line.replaceAll(/"[^"]*"/gu, `"${LABEL}"`)
    const colon = quoted.search(/:(?!:)/u)
    return colon === -1 ? quoted : `${quoted.slice(0, colon + 1)}${mark(quoted.slice(colon + 1))}`
}

/** A line of a chart whose lines are labels with values: the values stay. */
function valueLine(line: string): string {
    const word = BLOCK_WORD.exec(line)
    if (word !== null) return word[2] === undefined ? line : `${word[1] ?? ''} ${LABEL}`
    const colon = line.indexOf(':')
    const indent = /^\s*/u.exec(line)?.[0] ?? ''
    if (colon === -1) return `${indent}${mark(line.slice(indent.length))}`
    return `${indent}${LABEL}${line.slice(colon)}`
}

/** A line of a mind map: its indentation and the form of its node. */
function mindLine(line: string): string {
    const [, indent = '', rest = ''] = /^(\s*)(.*)$/u.exec(line) ?? []
    if (rest === 'mindmap' || rest.startsWith('::') || rest === '') return line
    const shaped = /^([^\s([{)]*)(\(\(|\(|\[|\{\{|\)\)|\))(.*?)(\)\)|\)|\]|\}\}|\(\(|\()$/u.exec(
        rest
    )
    return shaped === null
        ? `${indent}${LABEL}`
        : `${indent}${shaped[1] ?? ''}${shaped[2] ?? ''}${LABEL}${shaped[4] ?? ''}`
}

/** The form of a diagram: its lines without their labels. */
export function diagramForm(source: string): string[] {
    const lines = source.split('\n')
    const kind =
        lines
            .map((line) => line.trim())
            .find((line) => line !== '' && !line.startsWith('%%'))
            ?.split(/\s/u)[0] ?? ''
    const first = lines.findIndex((line) => line.trim().startsWith(kind))
    const form = /^(?:graph|flowchart)/u.test(kind)
        ? flowLine
        : kind === 'mindmap'
          ? mindLine
          : /^(?:pie|gantt|timeline|journey|quadrantChart|xychart)/u.test(kind)
            ? valueLine
            : messageLine
    return lines.map((line, index) => (index <= first ? line : form(line)))
}

/** True for a code block that holds a diagram. */
export function isDiagram(language: unknown): boolean {
    return typeof language === 'string' && language.toLowerCase() === 'mermaid'
}
