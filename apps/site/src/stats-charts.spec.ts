import { describe, expect, test } from 'bun:test'
import {
    axisNumber,
    barChart,
    barRowsHtml,
    dataTableHtml,
    escapeXml,
    largestOf,
    heatmapSvg,
    lineChart,
    meterSvg,
    niceScale,
    type Heatmap
} from './stats-charts.ts'

// The charts of the stats page (issue 58, slice C): SVG that the build
// writes, with no script. Every value here is invented.

describe('the scale of a chart', () => {
    test('takes a round step for about four grid lines, and a top on a step', () => {
        expect(niceScale(87)).toEqual({ top: 100, step: 25 })
        expect(niceScale(1234)).toEqual({ top: 1500, step: 500 })
        expect(niceScale(9)).toEqual({ top: 10, step: 5 })
        expect(niceScale(4)).toEqual({ top: 4, step: 1 })
    })

    test('has a top of 1 when every value is 0', () => {
        expect(niceScale(0)).toEqual({ top: 1, step: 1 })
    })

    test('writes the numbers of an axis short', () => {
        expect(axisNumber(0)).toBe('0')
        expect(axisNumber(1500)).toBe('1,500')
        expect(axisNumber(25000)).toBe('25k')
        expect(axisNumber(2500000)).toBe('2.5M')
    })
})

describe('a text in a chart', () => {
    test('is escaped', () => {
        expect(escapeXml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
            '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;'
        )
    })
})

describe('the line chart', () => {
    const points = [
        { label: 'Jan 2031', value: 0 },
        { label: 'Feb 2031', value: 50 },
        { label: 'Mar 2031', value: 100 }
    ]

    test('is an image with its text alternative, and no style attribute', () => {
        const svg = lineChart(points, { label: 'Notes by month', tone: 'magenta' })
        expect(svg.startsWith('<svg ')).toBe(true)
        expect(svg).toContain('role="img"')
        expect(svg).toContain('aria-label="Notes by month"')
        expect(svg).not.toContain('style=')
    })

    test('draws the line from the first to the last point', () => {
        const svg = lineChart(points, { label: 'Notes', tone: 'magenta' })
        expect(svg).toContain('d="M44 176 L198 93 L352 10"')
        expect(svg).toContain('d="M44 176 L198 93 L352 10 L352 176 L44 176 Z"')
    })

    test('names the grid lines and the first and last labels', () => {
        const svg = lineChart(points, { label: 'Notes', tone: 'magenta' })
        expect(svg).toContain('>100</text>')
        expect(svg).toContain('>Jan 2031</text>')
        expect(svg).toContain('>Mar 2031</text>')
    })

    test('escapes the labels', () => {
        const svg = lineChart([{ label: '<b>', value: 1 }], { label: 'A & B', tone: 'blue' })
        expect(svg).toContain('aria-label="A &amp; B"')
        expect(svg).toContain('>&lt;b&gt;</text>')
        expect(svg).not.toContain('<b>')
    })
})

describe('the bar chart', () => {
    test('draws one bar per point, its height by its value, with a title', () => {
        const svg = barChart(
            [
                { label: 'Jan 2031', value: 4 },
                { label: 'Feb 2031', value: 0 },
                { label: 'Mar 2031', value: 2 }
            ],
            { label: 'Commits', tone: 'green' }
        )
        expect(svg.match(/<rect /gu)?.length).toBe(3)
        expect(svg).toContain('height="166"')
        expect(svg).toContain('height="83"')
        expect(svg).toContain('<title>Jan 2031: 4</title>')
        expect(svg).toContain('class="fill-canvas-4"')
    })
})

describe('the meter', () => {
    test('puts its parts side by side on a track, as shares of 100', () => {
        const svg = meterSvg([
            { share: 25, tone: 'green' },
            { share: 50.5, tone: 'blue' }
        ])
        expect(svg).toContain('aria-hidden="true"')
        expect(svg).toContain('<rect width="100" height="10" class="fill-border"/>')
        expect(svg).toContain('<rect x="0" width="25" height="10" class="fill-canvas-4"/>')
        expect(svg).toContain('<rect x="25" width="50.5" height="10" class="fill-canvas-5"/>')
    })

    test('never goes past its track', () => {
        expect(meterSvg([{ share: 140, tone: 'magenta' }])).toContain(
            '<rect x="0" width="100" height="10" class="fill-secondary"/>'
        )
    })
})

describe('the heat map', () => {
    const heat: Heatmap = {
        weeks: 2,
        days: [
            { date: '2031-03-31', count: 0, level: 0, week: 0, weekday: 0 },
            { date: '2031-04-01', count: 3, level: 4, week: 0, weekday: 1 },
            { date: '2031-04-07', count: 1, level: 2, week: 1, weekday: 0 }
        ],
        months: [{ week: 0, label: 'Apr' }],
        total: 4
    }

    test('draws one square per day, by its week and its day', () => {
        const svg = heatmapSvg(heat, { label: 'Notes created by day', titles: true })
        expect(svg.match(/<rect /gu)?.length).toBe(3)
        expect(svg).toContain('<rect x="26" y="26" width="10" height="10" rx="2"')
        expect(svg).toContain('<rect x="38" y="14" width="10" height="10" rx="2"')
        expect(svg).toContain('<title>2031-04-01: 3 notes</title>')
        expect(svg).toContain('<title>2031-04-07: 1 note</title>')
        expect(svg).toContain('>Apr</text>')
        expect(svg).toContain('aria-label="Notes created by day"')
    })

    test('can leave the titles out', () => {
        expect(heatmapSvg(heat, { label: 'Notes', titles: false })).not.toContain('<title>')
    })

    test('gives each level its fill', () => {
        const svg = heatmapSvg(heat, { label: 'Notes', titles: false })
        expect(svg).toContain('class="fill-border"')
        expect(svg).toContain('class="fill-secondary" fill-opacity="1"')
        expect(svg).toContain('class="fill-secondary" fill-opacity="0.5"')
    })
})

describe('the largest value of a series', () => {
    test('is 0 for no value, and reads a long series with no spread', () => {
        expect(largestOf([])).toBe(0)
        expect(largestOf(Array.from({ length: 300_000 }, (_, index) => index))).toBe(299_999)
    })
})

describe('the rows of a bar list', () => {
    test('give each row its label, its meter and its text, escaped', () => {
        const html = barRowsHtml([
            { label: 'Beds & <Seeds>', parts: [{ share: 40, tone: 'magenta' }], text: '40' }
        ])
        expect(html.match(/<li /gu)?.length).toBe(1)
        expect(html).toContain('>Beds &amp; &lt;Seeds&gt;</span>')
        expect(html).toContain('<rect x="0" width="40" height="10" class="fill-secondary"/>')
        expect(html).toContain('>40</span>')
        expect(html).not.toContain('style=')
    })

    test('put a long text under the meter on a phone', () => {
        const row = { label: 'Seeds', parts: [], text: '2 done, 1 active, of 3' }
        expect(barRowsHtml([row])).not.toContain('col-start-2')
        expect(barRowsHtml([row], { longText: true })).toContain('col-start-2')
    })
})

describe('the data table of a chart', () => {
    const table = dataTableHtml({
        caption: 'Notes <made>',
        head: 'Month',
        valueHead: 'Notes',
        points: [
            { label: 'Jan 2031', value: 1200 },
            { label: 'Feb 2031', value: 3 }
        ]
    })

    test('folds, with a caption, its heads and one row per point', () => {
        expect(table.startsWith('<details ')).toBe(true)
        expect(table).toContain('>Data table</summary>')
        expect(table).toContain('<caption class="visually-hidden">Notes &lt;made&gt;</caption>')
        expect(table).toContain('aria-label="Notes &lt;made&gt;"')
        expect(table).toContain('<th scope="col" class="py-1 pr-4">Month</th>')
        expect(table.match(/<tr>/gu)?.length).toBe(3)
        expect(table).toContain('>1,200</td>')
    })
})
