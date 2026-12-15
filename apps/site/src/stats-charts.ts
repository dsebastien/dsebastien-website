// The charts of the stats page (issue 58, slice C): SVG that the build
// writes into the page, with no chart script, no other host and no script in
// the browser. The colors are classes of the tokens of the site (business
// rule 11), so a chart follows the theme and the mode; a chart has no style
// attribute, which the Content Security Policy blocks (`page-policy.ts`).
// Each chart is an image with a short text alternative; the page puts the
// numbers beside it as text or as a table. Every text is escaped.

/** A value of a chart, with its label: a month, a year, a kind. */
export interface ChartPoint {
    readonly label: string
    readonly value: number
}

/** The color of a series: the magenta of the brand, a blue or a green of the theme. */
export type Tone = 'magenta' | 'blue' | 'green'

/** The fill and the line of each tone: classes of the tokens of the theme. */
const TONES: Readonly<Record<Tone, { readonly fill: string; readonly line: string }>> = {
    magenta: { fill: 'fill-secondary', line: 'stroke-secondary' },
    blue: { fill: 'fill-canvas-5', line: 'stroke-canvas-5' },
    green: { fill: 'fill-canvas-4', line: 'stroke-canvas-4' }
}

/** One day of a heat map: its date, its count, its level (0 for none, 4 for the most) and its place. */
export interface HeatDay {
    readonly date: string
    readonly count: number
    readonly level: 0 | 1 | 2 | 3 | 4
    /** Its column, from 0. */
    readonly week: number
    /** Its row, from 0 for Monday. */
    readonly weekday: number
}

/** A heat map of the days: one square per day, one column per week. */
export interface Heatmap {
    readonly weeks: number
    readonly days: readonly HeatDay[]
    /** The short name of a month, over the column of the week of its first day. */
    readonly months: readonly { readonly week: number; readonly label: string }[]
    /** The sum of the counts of its days. */
    readonly total: number
    /** The day with the largest count, the first one when two are equal; none for no count. */
    readonly busiest?: { readonly date: string; readonly count: number }
}

/** A text for SVG or HTML: the five signs of markup are escaped. */
export function escapeXml(text: string): string {
    return text.replace(/[&<>"']/gu, (sign) => {
        switch (sign) {
            case '&':
                return '&amp;'
            case '<':
                return '&lt;'
            case '>':
                return '&gt;'
            case '"':
                return '&quot;'
            default:
                return '&#39;'
        }
    })
}

/** A number of a place in a chart: one decimal at most, with no `-0`. */
function place(value: number): string {
    const rounded = Math.round(value * 10) / 10
    return String(rounded === 0 ? 0 : rounded)
}

/**
 * The scale of a chart for its largest value: a round step (1, 2, 2.5 or 5
 * times a power of ten, a whole number) for about four grid lines, and the
 * top on a step. All zeros give a top of 1.
 */
export function niceScale(max: number): { top: number; step: number } {
    const raw = max / 4
    let step = 1
    for (let power = 1; step < raw; power *= 10) {
        step =
            [1, 2, 2.5, 5, 10]
                .map((factor) => factor * power)
                .filter((value) => Number.isInteger(value))
                .find((value) => value >= raw) ?? 10 * power
    }
    return { top: Math.max(step, Math.ceil(max / step) * step), step }
}

/** A number of an axis, short: `1,500`, `25k`, `2.5M`. */
export function axisNumber(value: number): string {
    if (value >= 1_000_000) {
        return `${String(Math.round(value / 100_000) / 10)}M`
    }
    if (value >= 10_000) {
        return `${String(Math.round(value / 100) / 10)}k`
    }
    return value.toLocaleString('en-US')
}

/** The frame of a chart of values over time. */
const WIDTH = 360
const HEIGHT = 200
const LEFT = 44
const RIGHT = 8
const TOP = 10
const BOTTOM = 24
const PLOT_WIDTH = WIDTH - LEFT - RIGHT
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM
const BASE = TOP + PLOT_HEIGHT

/** The options of a chart: its text alternative and its tone. */
export interface ChartOptions {
    readonly label: string
    readonly tone: Tone
}

function opening(width: number, height: number, label: string): string {
    return `<svg viewBox="0 0 ${String(width)} ${String(height)}" class="h-auto w-full" role="img" aria-label="${escapeXml(label)}" font-size="11">`
}

/** The grid lines and their numbers, from 0 to the top. */
function grid(top: number, step: number): string {
    const lines: string[] = []
    for (let value = 0; value <= top; value += step) {
        const y = place(BASE - (value / top) * PLOT_HEIGHT)
        lines.push(
            `<line x1="${String(LEFT)}" x2="${String(WIDTH - RIGHT)}" y1="${y}" y2="${y}" class="stroke-border"/>`,
            `<text x="${String(LEFT - 6)}" y="${y}" dy="4" text-anchor="end" class="fill-muted">${escapeXml(axisNumber(value))}</text>`
        )
    }
    return lines.join('')
}

/** The labels under a chart: the first, the last and two between them, at most. */
function xLabels(points: readonly ChartPoint[], xOf: (index: number) => number): string {
    const last = points.length - 1
    const shown = [...new Set([0, 1, 2, 3].map((part) => Math.round((part * last) / 3)))]
    return shown
        .map((index) => {
            const anchor =
                last === 0 ? 'middle' : index === 0 ? 'start' : index === last ? 'end' : 'middle'
            const x =
                last === 0
                    ? xOf(index)
                    : index === 0
                      ? LEFT
                      : index === last
                        ? WIDTH - RIGHT
                        : xOf(index)
            return `<text x="${place(x)}" y="${String(HEIGHT - 6)}" text-anchor="${anchor}" class="fill-muted">${escapeXml(points[index]?.label ?? '')}</text>`
        })
        .join('')
}

/**
 * A line chart of values over time, with the area under the line: the
 * cumulative notes, the notes published per month.
 */
export function lineChart(points: readonly ChartPoint[], options: ChartOptions): string {
    const { top, step } = niceScale(Math.max(0, ...points.map((point) => point.value)))
    const xOf = (index: number): number =>
        points.length === 1
            ? LEFT + PLOT_WIDTH / 2
            : LEFT + (index * PLOT_WIDTH) / (points.length - 1)
    const yOf = (value: number): number => BASE - (value / top) * PLOT_HEIGHT
    const line = points
        .map(
            (point, index) =>
                `${index === 0 ? 'M' : 'L'}${place(xOf(index))} ${place(yOf(point.value))}`
        )
        .join(' ')
    const tone = TONES[options.tone]
    const area =
        points.length === 0
            ? ''
            : `<path d="${line} L${place(xOf(points.length - 1))} ${place(BASE)} L${place(xOf(0))} ${place(BASE)} Z" class="${tone.fill}" fill-opacity="0.15"/>`
    return [
        opening(WIDTH, HEIGHT, options.label),
        grid(top, step),
        area,
        points.length === 0
            ? ''
            : `<path d="${line}" fill="none" class="${tone.line}" stroke-width="2" stroke-linejoin="round"/>`,
        points.length === 0 ? '' : xLabels(points, xOf),
        '</svg>'
    ].join('')
}

/** A bar chart of values over time, one bar per value, each with its value as its title. */
export function barChart(points: readonly ChartPoint[], options: ChartOptions): string {
    const { top, step } = niceScale(Math.max(0, ...points.map((point) => point.value)))
    const slot = PLOT_WIDTH / Math.max(1, points.length)
    const width = slot * 0.7
    const xOf = (index: number): number => LEFT + index * slot + slot / 2
    const tone = TONES[options.tone]
    const bars = points.map((point, index) => {
        const height = (point.value / top) * PLOT_HEIGHT
        return `<rect x="${place(xOf(index) - width / 2)}" y="${place(BASE - height)}" width="${place(width)}" height="${place(height)}" rx="1.5" class="${tone.fill}"><title>${escapeXml(`${point.label}: ${point.value.toLocaleString('en-US')}`)}</title></rect>`
    })
    return [
        opening(WIDTH, HEIGHT, options.label),
        grid(top, step),
        ...bars,
        points.length === 0 ? '' : xLabels(points, xOf),
        '</svg>'
    ].join('')
}

/** A part of a meter: a share of 100 and its tone. */
export interface MeterPart {
    readonly share: number
    readonly tone: Tone
}

/**
 * A meter: a flat bar with its parts side by side on a track, each as a
 * share of 100. It is decoration: the text beside it says the numbers.
 */
export function meterSvg(parts: readonly MeterPart[]): string {
    let start = 0
    const rects = parts.map((part) => {
        const width = Math.max(0, Math.min(100 - start, part.share))
        const rect = `<rect x="${place(start)}" width="${place(width)}" height="10" class="${TONES[part.tone].fill}"/>`
        start += width
        return rect
    })
    return `<svg viewBox="0 0 100 10" preserveAspectRatio="none" class="h-3 w-full rounded-pill" aria-hidden="true"><rect width="100" height="10" class="fill-border"/>${rects.join('')}</svg>`
}

/** The fill of each level of a heat map. */
const LEVELS: readonly string[] = [
    'class="fill-border"',
    'class="fill-secondary" fill-opacity="0.3"',
    'class="fill-secondary" fill-opacity="0.5"',
    'class="fill-secondary" fill-opacity="0.75"',
    'class="fill-secondary" fill-opacity="1"'
]

/** The size of a square of a heat map, its step, and the room of the names of the days and months. */
const CELL = 10
const CELL_STEP = 12
const DAY_NAMES = 26
const MONTH_NAMES = 14

/**
 * A heat map of the days: one square per day, in a column per week from
 * Monday, darker to brighter magenta for more notes. With `titles`, each
 * square names its day and its count under the pointer.
 */
export function heatmapSvg(
    heat: Heatmap,
    options: { readonly label: string; readonly titles: boolean }
): string {
    const width = DAY_NAMES + heat.weeks * CELL_STEP
    const height = MONTH_NAMES + 7 * CELL_STEP
    const days = [
        [0, 'Mon'],
        [2, 'Wed'],
        [4, 'Fri']
    ] as const
    return [
        opening(width, height, options.label).replace('font-size="11"', 'font-size="9"'),
        ...heat.months.map(
            (month) =>
                `<text x="${String(DAY_NAMES + month.week * CELL_STEP)}" y="10" class="fill-muted">${escapeXml(month.label)}</text>`
        ),
        ...days.map(
            ([row, name]) =>
                `<text x="0" y="${String(MONTH_NAMES + row * CELL_STEP + 8)}" class="fill-muted">${name}</text>`
        ),
        ...heat.days.map((day) => {
            const square = `<rect x="${String(DAY_NAMES + day.week * CELL_STEP)}" y="${String(MONTH_NAMES + day.weekday * CELL_STEP)}" width="${String(CELL)}" height="${String(CELL)}" rx="2" ${LEVELS[day.level] ?? ''}`
            return options.titles
                ? `${square}><title>${escapeXml(`${day.date}: ${day.count.toLocaleString('en-US')} ${day.count === 1 ? 'note' : 'notes'}`)}</title></rect>`
                : `${square}/>`
        }),
        '</svg>'
    ].join('')
}
