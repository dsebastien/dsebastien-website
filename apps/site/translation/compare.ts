import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MEASURED, priceOf, type Run } from './batch.ts'
import { readJson, TranslationStore } from './cache.ts'
import { checkTranslation, type Finding } from './check.ts'
import { cutNote } from './parts.ts'
import {
    publishedEntries,
    readPrivateProperties,
    readSource,
    type CanvasData,
    type SourceNote
} from './source.ts'

// The side by side page of a folder of translations: one HTML file with no
// network, the source on the left and the translation on the right, one above
// the other on a phone. It reads the results only, so the same command makes
// the page of a trial and of a batch.
//
//   bun apps/site/translation/compare.ts --content-store <folder>
//       --translations <folder> --sample <file> --output <file>
//       [--trial <text>] [--errors <file>]

interface SampleNote {
    readonly key: string
    readonly id: string
    readonly why: string
}

/** What a reader found: shown next to the findings of the check. */
interface ReaderError {
    readonly note: string
    readonly line: number
    readonly class: string
    readonly severity: string
    readonly better: string
}

interface Block {
    /** The first line of the block in its text, from 1. */
    readonly line: number
    readonly lines: readonly string[]
}

interface Row {
    readonly left: readonly Block[]
    readonly right: readonly Block[]
}

const escaped = (text: string): string =>
    text
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;')

/** The blocks of a text: what stands between two empty lines. Code, comments and properties are one block. */
function blocksOf(text: string, first = 1): Block[] {
    const blocks: Block[] = []
    let lines: string[] = []
    let start = first
    let fence = ''
    const close = (): void => {
        if (lines.length > 0) blocks.push({ line: start, lines })
        lines = []
    }
    for (const [index, line] of text.split('\n').entries()) {
        const mark = /^[ \t>]*(`{3,}|~{3,})/u.exec(line)?.[1]
        if (fence === '' && line.trim() === '') {
            close()
            continue
        }
        // A heading is a block of its own, also with no empty line around it.
        if (fence === '' && /^#{1,6} /u.test(line)) close()
        if (lines.length === 0) start = first + index
        lines.push(line)
        if (fence === '' && /^#{1,6} /u.test(line)) close()
        if (mark !== undefined) {
            if (fence === '') fence = mark
            else if (mark.startsWith(fence)) fence = ''
        }
    }
    close()
    return blocks
}

const isTranslation = (block: Block | undefined): boolean =>
    /^\s*> \[!translation\]/u.test(block?.lines[0] ?? '')

/** The blocks of the source next to the ones of the translation. The translation of a quote stands next to its quote. */
function rowsOf(source: readonly Block[], result: readonly Block[]): Row[] {
    const rows: { left: Block[]; right: Block[] }[] = []
    let at = 0
    for (const block of source) {
        const right: Block[] = []
        const next = result[at]
        if (next !== undefined) right.push(next)
        at += 1
        while (isTranslation(result[at]) && !isTranslation(block)) {
            const added = result[at]
            if (added !== undefined) right.push(added)
            at += 1
        }
        rows.push({ left: [block], right })
    }
    if (at < result.length) rows.push({ left: [], right: result.slice(at) })
    return rows
}

/** The text of a line as a reader sees it, with its links, code and emphasis. */
function inline(text: string): string {
    const kept: string[] = []
    const keep = (html: string): string => `\uE000${String(kept.push(html) - 1)}\uE000`
    const shown = text
        .replace(/(`+)([^`]+)\1/gu, (_, __, code: string) => keep(`<code>${escaped(code)}</code>`))
        .replace(/!\[\[([^\]|]*)\|?([^\]]*)\]\]/gu, (_, target: string, alt: string) =>
            keep(
                `<i class="file" title="${escaped(target)}">▣ ${escaped(alt === '' ? target : alt)}</i>`
            )
        )
        .replace(/\[\[([^\]|]*?)(?:\\?\|([^\]]*))?\]\]/gu, (_, target: string, label?: string) =>
            keep(`<u title="${escaped(target)}">${escaped(label ?? target)}</u>`)
        )
        .replace(/!\[([^\]]*)\]\([^)]*\)/gu, (_, alt: string) =>
            keep(`<i class="file">▣ ${escaped(alt === '' ? 'image' : alt)}</i>`)
        )
        .replace(/\[([^\]]*)\]\(([^)]*)\)/gu, (_, label: string, target: string) =>
            keep(`<u title="${escaped(target)}">${escaped(label)}</u>`)
        )
    return escaped(shown)
        .replace(/\*\*(.+?)\*\*/gu, '<b>$1</b>')
        .replace(/(?<![\p{L}\p{N}*])\*([^*\s][^*]*?)\*(?!\*)/gu, '<i>$1</i>')
        .replace(/(?<![\p{L}\p{N}_])_([^_\s][^_]*?)_(?![\p{L}\p{N}_])/gu, '<i>$1</i>')
        .replace(/==(.+?)==/gu, '<mark>$1</mark>')
        .replace(/~~(.+?)~~/gu, '<s>$1</s>')
        .replace(/\uE000(\d+)\uE000/gu, (_, index: string) => kept[Number(index)] ?? '')
}

function table(lines: readonly string[]): string {
    const rows = lines.map((line) =>
        line
            .trim()
            .replace(/^\||\|$/gu, '')
            .split(/(?<!\\)\|/u)
            .map((cell) => inline(cell.trim()))
    )
    const [head = [], , ...body] = rows
    const row = (cells: readonly string[], tag: string): string =>
        `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`
    return `<div class="table"><table>${row(head, 'th')}${body.map((cells) => row(cells, 'td')).join('')}</table></div>`
}

function blockHtml({ lines }: Block): string {
    const [first = ''] = lines
    if (/^[ \t>]*(?:`{3,}|~{3,})/u.test(first)) {
        return `<pre>${escaped(lines.join('\n'))}</pre>`
    }
    const heading = /^(#{1,6}) (.*)$/u.exec(first)
    if (heading !== null)
        return `<h4 class="h${String(heading[1]?.length ?? 1)}">${inline(heading[2] ?? '')}</h4>`
    if (/^\s*>/u.test(first)) {
        const inner = lines.map((line) => line.replace(/^\s*>\s?/u, ''))
        const callout = /^\[!(\w+)\][+-]?\s*(.*)$/u.exec(inner[0] ?? '')
        const title =
            callout === null
                ? ''
                : `<b class="callout">${inline(callout[2] === '' ? (callout[1] ?? '') : (callout[2] ?? ''))}</b><br>`
        const body = callout === null ? inner : inner.slice(1)
        const kind = callout?.[1] === 'translation' ? ' class="translation"' : ''
        const delimiter = (body[1] ?? '').trim()
        const content =
            body.length > 1 && /^\|?[\s:|-]+$/u.test(delimiter) && delimiter.includes('|')
                ? table(body)
                : body.map(inline).join('<br>')
        return `<blockquote${kind}>${title}${content}</blockquote>`
    }
    if (
        lines.length > 1 &&
        /^\s*\|?[\s:|-]*-[\s:|-]*$/u.test(lines[1] ?? '') &&
        first.includes('|')
    ) {
        return table(lines)
    }
    return `<p>${lines
        .map((line) => {
            const item = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/u.exec(line)
            if (item === null) return `<span class="line">${inline(line)}</span>`
            const depth = Math.min(
                5,
                Math.floor((item[1] ?? '').replace(/\t/gu, '    ').length / 2)
            )
            const sign = /\d/u.test(item[2] ?? '') ? (item[2] ?? '') : '•'
            return `<span class="line item d${String(depth)}">${sign} ${inline(item[3] ?? '')}</span>`
        })
        .join('')}</p>`
}

/** The properties that differ, as a block each. The others are the same by the check. */
function propertiesOf(source: string, result: string): { rows: Row[]; same: number } {
    const read = (text: string): Map<string, Block> => {
        const map = new Map<string, Block>()
        for (const [index, line] of text.split('\n').entries()) {
            if (index > 0 && line === '---') break
            const key = /^([\w-]+):/u.exec(line)?.[1]
            if (key !== undefined) map.set(key, { line: index + 1, lines: [line] })
        }
        return map
    }
    const before = read(source)
    const after = read(result)
    const rows: Row[] = []
    let same = 0
    for (const key of new Set([...before.keys(), ...after.keys()])) {
        const left = before.get(key)
        const right = after.get(key)
        if (left?.lines[0] === right?.lines[0]) same += 1
        else rows.push({ left: left ? [left] : [], right: right ? [right] : [] })
    }
    return { rows, same }
}

const bodyOf = (text: string): { text: string; line: number } => {
    const properties = /^---\n[\s\S]*?\n---[ \t]*\n?/u.exec(text)?.[0] ?? ''
    return { text: text.slice(properties.length), line: properties.split('\n').length }
}

interface Shown {
    readonly note: SourceNote
    readonly sample: SampleNote
    readonly state: string
    readonly html: string
    readonly price: number
    readonly refusals: number
    readonly doubts: number
    readonly errors: number
}

interface MarkOfRow {
    readonly line: number
    readonly html: string
}

function marksOf(findings: readonly Finding[], errors: readonly ReaderError[]): MarkOfRow[] {
    return [
        ...findings.map(({ rule, level, where, message }) => ({
            line: Number(
                /result line (\d+)/u.exec(where)?.[1] ?? /line (\d+)/u.exec(where)?.[1] ?? 1
            ),
            html: `<div class="finding ${level}"><b>${level === 'refuse' ? 'Refused' : 'To look at'}: ${escaped(rule)}</b> ${escaped(message)}</div>`
        })),
        ...errors.map((error) => ({
            line: error.line,
            html: `<div class="finding reader"><b>Reader, ${escaped(error.severity)}: ${escaped(error.class)}</b> ${escaped(error.better)}</div>`
        }))
    ].sort((left, right) => left.line - right.line)
}

function rowsHtml(rows: readonly Row[], marks: MarkOfRow[], isLast: boolean): string {
    return rows
        .map((row, index) => {
            const end =
                rows
                    .slice(index + 1)
                    .map(({ right }) => right[0]?.line)
                    .find((line) => line !== undefined) ??
                (isLast ? Number.POSITIVE_INFINITY : (row.right.at(-1)?.line ?? 0) + 1)
            const own: string[] = []
            while ((marks[0]?.line ?? Number.POSITIVE_INFINITY) < end)
                own.push(marks.shift()?.html ?? '')
            const same = row.left.map(({ lines }) => lines.join('\n'))
            const side = (blocks: readonly Block[], isResult: boolean): string =>
                blocks
                    .map((block) =>
                        isResult && same.includes(block.lines.join('\n'))
                            ? '<p class="same">the same</p>'
                            : blockHtml(block)
                    )
                    .join('')
            return `<div class="row${own.length > 0 ? ' marked' : ''}"><div class="s">${side(row.left, false)}</div><div class="r">${side(row.right, true)}</div>${own.join('')}</div>`
        })
        .join('\n')
}

function noteHtml(note: SourceNote, result: string, marks: MarkOfRow[]): string {
    if (note.kind === 'canvas') {
        const cards = (text: string): Block[] => {
            const canvas = JSON.parse(text) as CanvasData
            const texts = [
                ...(canvas.nodes ?? []).map(({ text, label }) => text ?? label),
                ...(canvas.edges ?? []).map(({ label }) => label)
            ]
            return texts.flatMap((shown) =>
                shown === undefined ? [] : [{ line: 1, lines: shown.split('\n') }]
            )
        }
        const right = cards(result)
        const rows = cards(note.text).map((left, index): Row => {
            const other = right[index]
            return {
                left: blocksOf(left.lines.join('\n')),
                right: other === undefined ? [] : blocksOf(other.lines.join('\n'))
            }
        })
        return rowsHtml(rows, marks, true)
    }
    const { rows, same } = propertiesOf(note.text, result)
    const source = bodyOf(note.text)
    const shown = bodyOf(result)
    return [
        rowsHtml(rows, marks, false),
        `<p class="same">${String(same)} other properties are the same.</p>`,
        rowsHtml(
            rowsOf(blocksOf(source.text, source.line), blocksOf(shown.text, shown.line)),
            marks,
            true
        )
    ].join('\n')
}

/** The price of each note: its share of the real price of its batches, by its characters. */
function realPrices(runs: readonly Run[]): Map<string, number> {
    const prices = new Map<string, number>()
    for (const { price = 0, requests } of runs) {
        const sizes = requests.flatMap(({ segments }) =>
            segments.map(({ noteId, parts }) => ({ noteId, size: parts.join('').length }))
        )
        const all = sizes.reduce((sum, { size }) => sum + size, 0)
        for (const { noteId, size } of sizes) {
            prices.set(noteId, (prices.get(noteId) ?? 0) + (price * size) / Math.max(1, all))
        }
    }
    return prices
}

const STYLE = `
:root{color-scheme:light dark;--page:#fff;--ink:#1a1a24;--soft:#5b5b6b;--line:#dcdce4;--well:#f5f5f9;--bad:#b3123a;--badb:#fde8ed;--doubt:#8a5a00;--doubtb:#fdf3dc;--reader:#1d4fb8;--readerb:#e8effd;--good:#116b3a}
@media (prefers-color-scheme:dark){:root{--page:#15151d;--ink:#ececf3;--soft:#a5a5b8;--line:#34344a;--well:#1e1e2a;--bad:#ff8fa8;--badb:#3d1622;--doubt:#f2c25c;--doubtb:#35290e;--reader:#9dbcff;--readerb:#16233f;--good:#6fd69c}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
header,main{max-width:84rem;margin:0 auto;padding:1rem}
h1{font-size:1.4rem;line-height:1.25;margin:.25rem 0 .5rem}
header p{margin:.4rem 0;color:var(--soft)}
header p b{color:var(--ink)}
label{display:inline-flex;gap:.5rem;align-items:center;min-height:44px}
input{width:1.2rem;height:1.2rem}
details{border-top:1px solid var(--line)}
summary{cursor:pointer;padding:.8rem 0;min-height:44px;font-weight:600}
summary small{display:block;font-weight:400;color:var(--soft)}
.why{color:var(--soft);margin:0 0 .75rem}
.row{display:grid;grid-template-columns:1fr 1fr;gap:0 1.5rem;border-top:1px solid var(--line);padding:.5rem 0;content-visibility:auto;contain-intrinsic-size:auto 5rem}
.row>*{min-width:0}
.s{color:var(--soft)}
.row p,.row h4,.row pre,.row blockquote{margin:0 0 .4rem}
.line{display:block}.item{padding-left:1rem;text-indent:-.8rem}.d1{margin-left:1rem}.d2{margin-left:2rem}.d3{margin-left:3rem}.d4,.d5{margin-left:4rem}
h4{font-size:1rem}.h1{font-size:1.3rem}.h2{font-size:1.15rem}
blockquote{border-left:3px solid var(--line);padding-left:.75rem}
.translation{border-color:var(--good)}
pre{background:var(--well);padding:.5rem;white-space:pre-wrap;font-size:.8rem;max-height:14rem;overflow:auto}
code{background:var(--well);padding:0 .25rem;font-size:.9em}
.table{overflow-x:auto}table{border-collapse:collapse;font-size:.9rem}td,th{border:1px solid var(--line);padding:.25rem .5rem;text-align:left;vertical-align:top;overflow-wrap:normal}
.file{color:var(--soft)}
.same{color:var(--soft);font-size:.85rem;margin:.25rem 0}
.finding{grid-column:1/-1;padding:.4rem .6rem;margin:.2rem 0;font-size:.9rem;border-radius:.3rem}
.refuse{background:var(--badb);color:var(--bad)}.doubt{background:var(--doubtb);color:var(--doubt)}.reader{background:var(--readerb);color:var(--reader)}
.bad{color:var(--bad)}.good{color:var(--good)}
body:has(#only:checked) .row:not(.marked),body:has(#only:checked) .same{display:none}
@media (max-width:48rem){.row{grid-template-columns:1fr;gap:.25rem}.s{font-size:.875rem;border-left:3px solid var(--line);padding-left:.6rem}}
`

function main(): Promise<void> {
    const { values } = parseArgs({
        options: {
            'content-store': { type: 'string', default: '' },
            'translations': { type: 'string', default: '' },
            'sample': { type: 'string', default: '' },
            'output': { type: 'string', default: '' },
            'trial': { type: 'string' },
            'errors': { type: 'string' }
        }
    })
    for (const name of ['content-store', 'translations', 'sample', 'output'] as const) {
        if (values[name] === '') throw new Error(`--${name} is missing`)
    }
    process.env['CONTENT_STORE'] = resolve(values['content-store'])
    return write(values)
}

async function write(values: {
    readonly translations: string
    readonly sample: string
    readonly output: string
    readonly trial?: string | undefined
    readonly errors?: string | undefined
}): Promise<void> {
    const store = new TranslationStore(resolve(values.translations))
    const sample = JSON.parse(readFileSync(values.sample, 'utf8')) as SampleNote[]
    const errors =
        values.errors === undefined
            ? []
            : (JSON.parse(readFileSync(values.errors, 'utf8')) as ReaderError[])
    const [entries, privateProperties] = await Promise.all([
        publishedEntries(),
        readPrivateProperties()
    ])
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const folder = join(store.folder, 'runs')
    const runs = (existsSync(folder) ? readdirSync(folder) : [])
        .filter((file) => file.endsWith('.json'))
        .map((file) => readJson(join(folder, file)) as Run)
    const model = runs[0]?.model ?? 'claude-sonnet-5-6'
    const prices = realPrices(runs)
    const shown: Shown[] = []
    for (const one of sample) {
        const entry = byId.get(one.id)
        if (entry === undefined) continue
        const note = await readSource(entry, privateProperties)
        const record = store.record(note.id, note.from, note.to)
        const file = join(
            store.folder,
            'texts',
            note.to,
            `${note.id}.${note.kind === 'canvas' ? 'canvas' : 'md'}`
        )
        const cut = cutNote(note)
        const size = cut.parts.reduce((sum, part) => sum + part.text.length, 0)
        // A refused translation has no file: the page shows it from its parts.
        let result: string | undefined
        if (record.state === 'shown' && existsSync(file)) result = readFileSync(file, 'utf8')
        else {
            try {
                const texts = new Map(record.parts.map((part) => [part.source, part.text]))
                result = cut.restore(
                    new Map(
                        cut.parts.flatMap(({ index, text }) => {
                            const translation = texts.get(text)
                            return translation === undefined ? [] : [[index, translation] as const]
                        })
                    )
                )
            } catch {
                result = undefined
            }
        }
        const findings =
            result === undefined
                ? []
                : checkTranslation({
                      source: note.text,
                      result,
                      from: note.from,
                      to: note.to,
                      kind: note.kind,
                      ...(note.noteType === undefined ? {} : { noteType: note.noteType })
                  })
        const own = errors.filter((error) => error.note === one.key)
        const expected = priceOf(model, {
            // The instructions of a request stand for about 9,000 characters of text.
            input: size * MEASURED.input * 1.15,
            cacheWrite: 0,
            cacheRead: 0,
            output: size * MEASURED.output,
            thinking: 0
        })
        shown.push({
            note,
            sample: one,
            state: record.state,
            html:
                result === undefined
                    ? `<p class="bad">There is no whole translation: ${escaped(record.findings.join(' ').slice(0, 600))} The source stays online.</p>`
                    : noteHtml(note, result, marksOf(findings, own)),
            price: values.trial === undefined ? (prices.get(note.id) ?? 0) : expected,
            refusals: findings.filter(({ level }) => level === 'refuse').length,
            doubts: findings.filter(({ level }) => level !== 'refuse').length,
            errors: own.length
        })
    }
    const total = shown.reduce((sum, { price }) => sum + price, 0)
    const accepted = shown.filter(({ state }) => state === 'shown').length
    const isTrial = values.trial !== undefined
    const notes = shown
        .map(({ note, sample: one, state, html, price, refusals, doubts, errors: read }) => {
            const name = (note.path.split('/').at(-1) ?? '').replace(/\.(?:md|canvas)$/u, '')
            const status =
                state === 'shown'
                    ? '<span class="good">accepted</span>'
                    : `<span class="bad">${state === 'refused' ? 'refused' : 'not complete'}</span>`
            const marks = [
                refusals > 0 ? `${String(refusals)} refused` : '',
                doubts > 0 ? `${String(doubts)} to look at` : '',
                read > 0 ? `${String(read)} of the readers` : ''
            ].filter((text) => text !== '')
            return `<details><summary>${escaped(name)}<small>${note.from === 'en' ? 'English → French' : 'French → English'} · ${escaped(note.noteType ?? note.kind)} · ${note.text.length.toLocaleString('en-US')} characters · ${status}${marks.length > 0 ? ` · ${marks.join(', ')}` : ''} · ${isTrial ? 'about ' : ''}$${price.toFixed(4)}</small></summary><p class="why">${escaped(one.why)}</p>
${html}</details>`
        })
        .join('\n')
    const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>The translations side by side</title><style>${STYLE}</style></head><body>
<header><h1>The translations side by side</h1>
<p>${values.trial === undefined ? 'Results of the batch.' : escaped(values.trial)}</p>
<p><b>${String(shown.length)} notes</b>, ${String(accepted)} accepted by the check, ${String(shown.length - accepted)} not. Model ${escaped(model)}. Price of these notes: <b>${isTrial ? 'about ' : ''}$${total.toFixed(2)}</b>${isTrial ? ' in a batch, computed from the characters' : ''}.</p>
<p>The source is on the left, or above on a phone. Tap a note to open it. Red: the check refused it. Yellow: the check is not sure.${errors.length > 0 ? ' Blue: what the two readers found.' : ''} A green line marks the translation under a quote.</p>
<label><input type="checkbox" id="only"> Only the places with a mark</label></header>
<main>
${notes}
</main></body></html>
`
    writeFileSync(values.output, page)
    process.stdout.write(
        `${values.output}: ${String(shown.length)} notes, ${String(accepted)} accepted, ${String(Math.round(page.length / 1000))} KB\n`
    )
}

await main()
