// The prototype of issue 140: a color per note type for the type badge. This
// script writes `index.html`, one page with no request and no script: the
// colors and the contrast tables are computed here, the controls are radio
// buttons that CSS reads with `:has()`. Run it again after a change:
//
//     bun prototypes/type-colors/generate.ts && bunx prettier --write prototypes/type-colors

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// ---------------------------------------------------------------- the themes

type ThemeName = 'aurora' | 'signal'
type ModeName = 'dark' | 'light'

/** The tokens of a theme and a mode that the page uses, from `apps/site/src/styles/themes/`. */
interface Tokens {
    background: string
    surface: string
    surfaceElevated: string
    well: string
    glow: string
    primary: string
    muted: string
    secondary: string
    eyebrow: string
    link: string
    badge: string
    onBadge: string
    badgeEdge: string
    border: string
    borderStrong: string
    shadowCard: string
    pageFill: string
    bandFill: string
    cardFill: string
    radiusCard: string
    radiusControl: string
    cardPad: string
    tracking: string
    eyebrowFont: string
    eyebrowMarker: string
    stripFill: string
    stripHeight: string
}

const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
const SANS =
    "'Noto Sans Variable', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif"

const auroraFills = {
    pageFill:
        'radial-gradient(70rem 40rem at 0% -10rem, var(--glow), transparent 70%), radial-gradient(60rem 36rem at 100% -6rem, var(--glow), transparent 70%), var(--background)',
    bandFill:
        'radial-gradient(60rem 24rem at 0% 0%, var(--glow), transparent 70%), linear-gradient(180deg, var(--surface), var(--background))',
    cardFill: 'linear-gradient(160deg, var(--surface-elevated), var(--surface) 55%)',
    radiusCard: '1.125rem',
    radiusControl: '0.625rem',
    cardPad: '1.25rem',
    tracking: '-0.04em',
    eyebrowFont: SANS,
    eyebrowMarker: '1rem',
    stripHeight: '2px'
}

const signalFills = {
    pageFill: 'var(--background)',
    bandFill: 'radial-gradient(50rem 18rem at 100% 0%, var(--glow), transparent 70%), var(--well)',
    cardFill: 'linear-gradient(180deg, var(--surface-elevated), var(--surface) 3rem)',
    radiusCard: '0.625rem',
    radiusControl: '0.375rem',
    cardPad: '1.125rem',
    tracking: '-0.035em',
    eyebrowFont: MONO,
    eyebrowMarker: '1.25rem',
    stripHeight: '3px'
}

const THEMES: Record<ThemeName, Record<ModeName, Tokens>> = {
    aurora: {
        dark: {
            ...auroraFills,
            background: '#151a2c',
            surface: '#1d2338',
            surfaceElevated: '#262d46',
            well: '#10131f',
            glow: '#2a1d40',
            primary: '#f3f4fb',
            muted: '#aeb3cc',
            secondary: '#e5007d',
            eyebrow: '#c4b5fd',
            link: '#f9a8d4',
            badge: '#7c3aed',
            onBadge: '#ffffff',
            badgeEdge: '#a78bfa',
            border: 'rgb(196 181 253 / 0.14)',
            borderStrong: 'rgb(196 181 253 / 0.3)',
            shadowCard: 'inset 0 1px 0 rgb(255 255 255 / 0.06), 0 16px 40px -20px rgb(0 0 0 / 0.8)',
            stripFill: 'linear-gradient(90deg, #e5007d, #a78bfa, #ff4fa8, #e5007d)'
        },
        light: {
            ...auroraFills,
            background: '#f6f5fc',
            surface: '#ffffff',
            surfaceElevated: '#efedfb',
            well: '#e9e6f7',
            glow: '#f7e4f3',
            primary: '#17162b',
            muted: '#55567a',
            secondary: '#d10070',
            eyebrow: '#6d28d9',
            link: '#b0005f',
            badge: '#7c3aed',
            onBadge: '#ffffff',
            badgeEdge: '#7c3aed',
            border: 'rgb(23 22 43 / 0.08)',
            borderStrong: 'rgb(23 22 43 / 0.2)',
            shadowCard: '0 1px 2px rgb(23 22 43 / 0.06), 0 12px 32px -16px rgb(76 29 149 / 0.25)',
            stripFill: 'linear-gradient(90deg, #d10070, #c026d3, #e5007d, #d10070)'
        }
    },
    signal: {
        dark: {
            ...signalFills,
            background: '#1d2129',
            surface: '#262b35',
            surfaceElevated: '#2f3542',
            well: '#171a21',
            glow: '#2e2236',
            primary: '#f5f6f8',
            muted: '#b4b9c4',
            secondary: '#e5007d',
            eyebrow: '#ff6fb5',
            link: '#ff6fb5',
            badge: '#d10070',
            onBadge: '#ffffff',
            badgeEdge: '#d10070',
            border: 'rgb(255 255 255 / 0.09)',
            borderStrong: 'rgb(255 255 255 / 0.24)',
            shadowCard:
                'inset 0 1px 0 rgb(255 255 255 / 0.05), 0 2px 4px rgb(0 0 0 / 0.3), 0 10px 24px -10px rgb(0 0 0 / 0.6)',
            stripFill: 'linear-gradient(90deg, #e5007d, #ff6fb5, #e5007d)'
        },
        light: {
            ...signalFills,
            background: '#fbf6f9',
            surface: '#ffffff',
            surfaceElevated: '#f7edf3',
            well: '#f1e5ed',
            glow: '#fbe0ee',
            primary: '#1b1220',
            muted: '#5d5163',
            secondary: '#d10070',
            eyebrow: '#b8005f',
            link: '#b8005f',
            badge: '#d10070',
            onBadge: '#ffffff',
            badgeEdge: '#d10070',
            border: 'rgb(27 18 32 / 0.09)',
            borderStrong: 'rgb(27 18 32 / 0.24)',
            shadowCard: '0 1px 2px rgb(27 18 32 / 0.06), 0 8px 20px -10px rgb(27 18 32 / 0.18)',
            stripFill: 'linear-gradient(90deg, #d10070, #b8005f, #d10070)'
        }
    }
}

/** The surfaces that a badge stands on: the title band, the cards, the page. */
const SURFACES = ['background', 'surface', 'surfaceElevated', 'well', 'glow'] as const

// ---------------------------------------------------------------- the types

type FamilyName = 'knowledge' | 'work' | 'reading' | 'screen' | 'music' | 'people' | 'others'

interface Family {
    readonly label: string
    /** The hand-picked color of way A: an OKLCH hue and chroma. */
    readonly hue: number
    readonly chroma: number
}

const FAMILIES: Record<FamilyName, Family> = {
    knowledge: { label: 'Knowledge notes', hue: 292, chroma: 0.17 },
    work: { label: 'My work', hue: 354, chroma: 0.19 },
    reading: { label: 'Library: reading', hue: 68, chroma: 0.14 },
    screen: { label: 'Library: screen and games', hue: 200, chroma: 0.12 },
    music: { label: 'Library: music', hue: 145, chroma: 0.15 },
    people: { label: 'People', hue: 250, chroma: 0.16 },
    others: { label: 'Others (and every type not in the table)', hue: 260, chroma: 0.03 }
}

interface NoteType {
    readonly name: string
    readonly label: string
    readonly family: FamilyName
    /** The hand-picked color of way B: an OKLCH hue and chroma. */
    readonly hue: number
    readonly chroma: number
    /** True for a type that is not in `type-labels.ts`: it shows the fallback of A and B. */
    readonly unknown?: boolean
}

function t(name: string, label: string, family: FamilyName, hue: number, chroma: number): NoteType {
    return { name, label, family, hue, chroma }
}

// The labels of `apps/site/src/type-labels.ts`, by family. In B the types of a
// family keep the hue zone of the family; the chroma alternates so that two
// neighbors differ.
const TYPES: readonly NoteType[] = [
    t('ai-wiki-articles', 'AI wiki article', 'knowledge', 262, 0.15),
    t('literature-notes', 'Literature note', 'knowledge', 274, 0.11),
    t('dots', 'Dot', 'knowledge', 284, 0.16),
    t('permanent-notes', 'Permanent note', 'knowledge', 294, 0.18),
    t('expressions', 'Expression', 'knowledge', 304, 0.12),
    t('quotes', 'Quote', 'knowledge', 314, 0.17),
    t('maps-of-content', 'Map of content', 'knowledge', 324, 0.13),
    t('own-poems', 'My poem', 'work', 336, 0.18),
    t('own-quotes', 'My quote', 'work', 344, 0.13),
    t('own-stories', 'My story', 'work', 352, 0.19),
    t('own-articles', 'Article', 'work', 0, 0.2),
    t('own-newsletters', 'Newsletter', 'work', 8, 0.14),
    t('own-news', 'News', 'work', 16, 0.18),
    t('own-books', 'My book', 'work', 26, 0.15),
    t('own-products', 'Product', 'work', 36, 0.17),
    t('knowii-event-transcripts', 'Knowii event transcript', 'work', 44, 0.11),
    t('book-notes', 'Book', 'reading', 58, 0.15),
    t('comic-albums', 'Comic', 'reading', 68, 0.12),
    t('comic-series', 'Comic series', 'reading', 76, 0.15),
    t('manga', 'Manga', 'reading', 86, 0.11),
    t('poems', 'Poem', 'reading', 96, 0.13),
    t('music-albums', 'Album', 'music', 112, 0.14),
    t('music-recordings', 'Music recording', 'music', 122, 0.11),
    t('music-works', 'Music work', 'music', 132, 0.15),
    t('music-theory', 'Music theory', 'music', 142, 0.1),
    t('guitar-arrangements', 'Guitar arrangement', 'music', 152, 0.15),
    t('guitar-chords', 'Guitar chord', 'music', 162, 0.11),
    t('guitar-strumming-patterns', 'Strumming pattern', 'music', 170, 0.14),
    t('movies', 'Movie', 'screen', 180, 0.12),
    t('tv-shows', 'TV show', 'screen', 188, 0.09),
    t('tv-seasons', 'TV season', 'screen', 196, 0.12),
    t('anime', 'Anime', 'screen', 204, 0.09),
    t('video-games', 'Video game', 'screen', 214, 0.12),
    t('board-games', 'Board game', 'screen', 224, 0.1),
    t('board-game-items', 'Board game item', 'screen', 230, 0.07),
    t('persons', 'Person', 'people', 242, 0.17),
    t('music-artists', 'Music artist', 'people', 252, 0.12),
    t('folder-notes', 'Folder note', 'others', 260, 0.03),
    t('personal-notes', 'Personal note', 'others', 220, 0.05),
    // Not in the table: the label is the display name of the Starter Kit.
    { ...t('recipes', 'Recipes', 'others', 0, 0), unknown: true }
]

// ---------------------------------------------------------------- color math

interface Rgb {
    r: number
    g: number
    b: number
}

/** OKLCH to linear sRGB (Björn Ottosson's matrices). */
function oklchToLinear(l: number, c: number, h: number): Rgb {
    const a = c * Math.cos((h * Math.PI) / 180)
    const b = c * Math.sin((h * Math.PI) / 180)
    const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
    return {
        r: 4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1,
        g: -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
        b: -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1
    }
}

function inGamut({ r, g, b }: Rgb): boolean {
    const e = 1e-6
    return [r, g, b].every((v) => v >= -e && v <= 1 + e)
}

function encode(v: number): number {
    const x = Math.min(1, Math.max(0, v))
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
}

/** An OKLCH color as a hex sRGB color; out of gamut, the chroma goes down (CSS Color 4). */
function oklch(l: number, c: number, h: number): string {
    let low = 0
    let high = c
    if (!inGamut(oklchToLinear(l, c, h))) {
        for (let i = 0; i < 30; i++) {
            const mid = (low + high) / 2
            if (inGamut(oklchToLinear(l, mid, h))) low = mid
            else high = mid
        }
        high = low
    }
    const { r, g, b } = oklchToLinear(l, high, h)
    return `#${[r, g, b]
        .map((v) =>
            Math.round(encode(v) * 255)
                .toString(16)
                .padStart(2, '0')
        )
        .join('')}`
}

function luminance(hex: string): number {
    const channel = (offset: number): number => {
        const v = parseInt(hex.slice(offset, offset + 2), 16) / 255
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(one: string, two: string): number {
    const [high, low] = [luminance(one), luminance(two)].sort((x, y) => y - x)
    return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)
}

// ---------------------------------------------------------------- the ways

type WayName = 'now' | 'a' | 'b' | 'c'

/** The colors of one badge: the top and the bottom of its fill, its text and its edge. */
interface Badge {
    top: string
    bottom: string
    text: string
    edge: string
}

/** The lightness and the chroma of a theme and a mode: the start of A and B, the fixed values of C. */
const LEVELS: Record<ThemeName, Record<ModeName, { l: number; c: number; edgeL: number }>> = {
    aurora: { dark: { l: 0.55, c: 0.16, edgeL: 0.8 }, light: { l: 0.52, c: 0.16, edgeL: 0.44 } },
    signal: { dark: { l: 0.54, c: 0.15, edgeL: 0.78 }, light: { l: 0.52, c: 0.15, edgeL: 0.44 } }
}

const WHITE = '#ffffff'

function worstSurface(color: string, tokens: Tokens): { ratio: number; surface: string } {
    let worst = { ratio: Infinity, surface: '' }
    for (const name of SURFACES) {
        const ratio = contrast(color, tokens[name])
        if (ratio < worst.ratio) worst = { ratio, surface: name }
    }
    return worst
}

/** A badge from a hue and a chroma. `solve` lowers the fill and moves the edge until both pass AA. */
function badgeOf(
    hue: number,
    chroma: number,
    theme: ThemeName,
    mode: ModeName,
    solve: boolean
): Badge {
    const level = LEVELS[theme][mode]
    const tokens = THEMES[theme][mode]
    let l = level.l
    // A little margin over 4.5, so that a rounding of the browser cannot fail it.
    while (solve && contrast(WHITE, oklch(l, chroma, hue)) < 4.6 && l > 0.2) l -= 0.005
    let edgeL = level.edgeL
    const step = mode === 'dark' ? 0.005 : -0.005
    const edgeChroma = mode === 'dark' ? chroma * 0.75 : chroma
    while (solve && worstSurface(oklch(edgeL, edgeChroma, hue), tokens).ratio < 3.1) {
        edgeL += step
        if (edgeL <= 0.1 || edgeL >= 0.98) break
    }
    return {
        top: oklch(l, chroma, hue),
        bottom: oklch(l - 0.06, chroma, hue),
        text: WHITE,
        edge: oklch(edgeL, edgeChroma, hue)
    }
}

/** The hue of way C: FNV-1a over the canonical name, in tenths of a degree. */
function hashHue(name: string): number {
    let hash = 0x811c9dc5
    for (const char of name) {
        hash ^= char.codePointAt(0) ?? 0
        hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return (hash % 3600) / 10
}

function colorOf(type: NoteType, way: WayName, theme: ThemeName, mode: ModeName): Badge {
    const tokens = THEMES[theme][mode]
    switch (way) {
        case 'now':
            return {
                top: tokens.badge,
                bottom: tokens.badge,
                text: tokens.onBadge,
                edge: tokens.badgeEdge
            }
        case 'a': {
            const family = FAMILIES[type.family]
            return badgeOf(family.hue, family.chroma, theme, mode, true)
        }
        case 'b': {
            // A type that is not in the table takes the color of the others.
            const source = type.unknown === true ? FAMILIES.others : type
            return badgeOf(source.hue, source.chroma, theme, mode, true)
        }
        case 'c': {
            const level = LEVELS[theme][mode]
            return badgeOf(hashHue(type.name), level.c, theme, mode, false)
        }
    }
}

// ---------------------------------------------------------------- the page

const THEME_NAMES: readonly ThemeName[] = ['aurora', 'signal']
const MODE_NAMES: readonly ModeName[] = ['dark', 'light']
const WAY_NAMES: readonly WayName[] = ['a', 'b', 'c', 'now']
const WAY_LABELS: Record<WayName, string> = {
    a: 'A: per family',
    b: 'B: per type',
    c: 'C: hash',
    now: 'Now: one color'
}

const kebab = (text: string): string => text.replace(/[A-Z]/gu, (x) => `-${x.toLowerCase()}`)
const on = (theme: ThemeName, mode: ModeName, way?: WayName): string =>
    `:root:has(#theme-${theme}:checked):has(#mode-${mode}:checked)${
        way === undefined ? '' : `:has(#way-${way}:checked)`
    }`

function themeCss(): string {
    const rules: string[] = []
    for (const theme of THEME_NAMES) {
        for (const mode of MODE_NAMES) {
            const tokens = THEMES[theme][mode]
            const vars = (Object.entries(tokens) as [string, string][])
                .map(([key, value]) => `--${kebab(key)}:${value};`)
                .join('')
            rules.push(`${on(theme, mode)}{color-scheme:${mode};${vars}}`)
        }
    }
    return rules.join('\n')
}

function badgeCss(): string {
    const rules: string[] = []
    for (const theme of THEME_NAMES) {
        for (const mode of MODE_NAMES) {
            for (const way of WAY_NAMES) {
                const vars = TYPES.map((type) => {
                    const c = colorOf(type, way, theme, mode)
                    return `--${type.name}:${c.top} ${c.bottom} ${c.edge};`
                })
                    .join('')
                    .replace(
                        /--([a-z-]+):(#\w+) (#\w+) (#\w+);/gu,
                        '--$1-t:$2;--$1-b:$3;--$1-e:$4;'
                    )
                rules.push(`${on(theme, mode, way)}{${vars}}`)
            }
        }
    }
    for (const type of TYPES) {
        const n = type.name
        rules.push(`.t-${n}{--bt:var(--${n}-t);--bb:var(--${n}-b);--be:var(--${n}-e)}`)
    }
    // A table shows for its theme, its mode and its way only.
    for (const theme of THEME_NAMES) {
        for (const mode of MODE_NAMES) {
            for (const way of WAY_NAMES) {
                rules.push(`${on(theme, mode, way)} #table-${theme}-${mode}-${way}{display:block}`)
            }
        }
    }
    for (const way of WAY_NAMES) {
        rules.push(`:root:has(#way-${way}:checked) .about-${way}{display:block}`)
    }
    return rules.join('\n')
}

const esc = (text: string): string =>
    text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

function badge(type: NoteType): string {
    return `<span class="badge t-${type.name}">${esc(type.label)}</span>`
}

function typeNamed(name: string): NoteType {
    const type = TYPES.find((x) => x.name === name)
    if (type === undefined) throw new Error(`No type ${name}`)
    return type
}

function titleBand(title: string, typeName: string, created: string, updated: string): string {
    return `<div class="title-band"><div class="band-inner">
<h3 class="display note-title">${esc(title)}</h3>
<p class="meta"><a class="badge-link" href="#grid">${badge(typeNamed(typeName))}</a>
<span>Created <time>${created}</time></span><span>Updated <time>${updated}</time></span></p>
</div></div>`
}

const BANDS: readonly [string, string, string, string][] = [
    ['The Zettelkasten method', 'permanent-notes', '2021-03-14', '2026-11-20'],
    ['Arrival', 'movies', '2023-01-08', '2026-10-02'],
    ['Niklas Luhmann', 'persons', '2020-11-30', '2026-09-17'],
    [
        'Knowii Community Call: building a second brain with Obsidian and AI agents',
        'knowii-event-transcripts',
        '2025-06-12',
        '2026-11-27'
    ]
]

const ROWS: readonly [string, string, string][] = [
    ['How to Take Smart Notes', 'book-notes', '2026-11-28'],
    ['Evergreen notes should be concept-oriented', 'permanent-notes', '2026-11-27'],
    ['The Last of Us', 'tv-shows', '2026-11-26'],
    ['Travis strumming in 6/8', 'guitar-strumming-patterns', '2026-11-25'],
    ['Sönke Ahrens', 'persons', '2026-11-24'],
    ['Obsidian Starter Kit', 'own-products', '2026-11-23'],
    ['Wingspan: European expansion', 'board-game-items', '2026-11-22'],
    ['Personal knowledge management', 'maps-of-content', '2026-11-21'],
    ['Bach: Cello Suite No. 1', 'music-works', '2026-11-20'],
    ['Weekly newsletter 214', 'own-newsletters', '2026-11-19'],
    ['Sourdough loaf', 'recipes', '2026-11-18'],
    ['Folder: Projects', 'folder-notes', '2026-11-17']
]

function list(): string {
    const items = ROWS.map(
        ([title, type, date]) => `<li><a class="card-link" href="#grid">
<span class="row-title">${esc(title)}</span>
<span class="row-meta">${badge(typeNamed(type))}<span>Added <time>${date}</time></span></span>
</a></li>`
    ).join('\n')
    return `<ol class="note-list">${items}</ol>`
}

function grid(): string {
    const groups = (Object.keys(FAMILIES) as FamilyName[]).map((family) => {
        const cells = TYPES.filter((x) => x.family === family)
            .map(
                (type) =>
                    `<li>${badge(type)}<code>${type.name}${type.unknown === true ? ' (not in the table)' : ''}</code></li>`
            )
            .join('')
        return `<section class="family"><h3 class="family-title">${FAMILIES[family].label}</h3><ul class="badge-grid">${cells}</ul></section>`
    })
    return groups.join('\n')
}

const fmt = (x: number): string => x.toFixed(2)
const surfaceLabel = (name: string): string => kebab(name).replace('-', ' ')

interface Count {
    pass: number
    total: number
}

function check(type: NoteType, way: WayName, theme: ThemeName, mode: ModeName) {
    const tokens = THEMES[theme][mode]
    const c = colorOf(type, way, theme, mode)
    const text = Math.min(contrast(c.text, c.top), contrast(c.text, c.bottom))
    const edge = worstSurface(c.edge, tokens)
    return { text, edge, pass: text >= 4.5 && edge.ratio >= 3 }
}

function countOf(way: WayName, theme: ThemeName, mode: ModeName): Count {
    const results = TYPES.map((type) => check(type, way, theme, mode))
    return { pass: results.filter((x) => x.pass).length, total: results.length }
}

function tables(): string {
    const out: string[] = []
    for (const theme of THEME_NAMES) {
        for (const mode of MODE_NAMES) {
            for (const way of WAY_NAMES) {
                const count = countOf(way, theme, mode)
                const rows = TYPES.map((type) => {
                    const r = check(type, way, theme, mode)
                    const textClass = r.text < 4.5 ? ' class="fail"' : ''
                    const edgeClass = r.edge.ratio < 3 ? ' class="fail"' : ''
                    return `<tr><td>${badge(type)}</td><td${textClass}>${fmt(r.text)}</td><td${edgeClass}>${fmt(r.edge.ratio)}<small>${surfaceLabel(r.edge.surface)}</small></td></tr>`
                }).join('')
                out.push(`<div class="contrast" id="table-${theme}-${mode}-${way}">
<p class="count">${WAY_LABELS[way]}, ${theme} ${mode}: <strong>${String(count.pass)} of ${String(count.total)}</strong> types pass.</p>
<table><thead><tr><th>Type</th><th>Text on fill</th><th>Edge on surface (worst)</th></tr></thead><tbody>${rows}</tbody></table></div>`)
            }
        }
    }
    return out.join('\n')
}

function summary(): string {
    const head = THEME_NAMES.flatMap((theme) =>
        MODE_NAMES.map((mode) => `<th>${theme} ${mode}</th>`)
    ).join('')
    const rows = WAY_NAMES.map((way) => {
        const cells = THEME_NAMES.flatMap((theme) =>
            MODE_NAMES.map((mode) => {
                const count = countOf(way, theme, mode)
                const failClass = count.pass < count.total ? ' class="fail"' : ''
                return `<td${failClass}>${String(count.pass)}/${String(count.total)}</td>`
            })
        ).join('')
        return `<tr><th>${WAY_LABELS[way]}</th>${cells}</tr>`
    }).join('')
    return `<div class="table-wrap"><table class="summary"><thead><tr><th>Way</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
}

function radios(name: string, values: readonly string[], labels: readonly string[], first: string) {
    return values
        .map(
            (value, index) =>
                `<input type="radio" name="${name}" id="${name}-${value}" value="${value}"${value === first ? ' checked' : ''}><label for="${name}-${value}">${labels[index] ?? value}</label>`
        )
        .join('')
}

function families(): string {
    return (Object.keys(FAMILIES) as FamilyName[])
        .map((family) => {
            const members = TYPES.filter((x) => x.family === family)
                .map((x) => x.label)
                .join(', ')
            return `<li><strong>${FAMILIES[family].label}</strong> (hue ${String(FAMILIES[family].hue)}): ${esc(members)}</li>`
        })
        .join('')
}

const levelsText = THEME_NAMES.flatMap((theme) =>
    MODE_NAMES.map((mode) => {
        const level = LEVELS[theme][mode]
        return `${theme} ${mode}: L ${String(level.l)}, C ${String(level.c)}`
    })
).join('; ')

const STYLE = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:${SANS};color:var(--primary);background:var(--page-fill);background-color:var(--background);line-height:1.5;min-height:100vh}
.controls input{position:absolute;opacity:0;pointer-events:none}
.controls{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;padding:.5rem 1rem;background:var(--surface);border-bottom:1px solid var(--border-strong);box-shadow:0 8px 24px -16px rgb(0 0 0 / .6)}
.controls::after{content:"";position:absolute;left:0;right:0;bottom:calc(-1 * var(--strip-height));height:var(--strip-height);background:var(--strip-fill)}
.group{display:flex;flex-wrap:wrap;gap:.25rem;align-items:center}
.group-name{font-size:.75rem;color:var(--muted);margin-right:.25rem;text-transform:uppercase;letter-spacing:.1em;font-family:var(--eyebrow-font)}
.controls label{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 .75rem;border-radius:var(--radius-control);background:var(--well);color:var(--primary);font-size:.875rem;cursor:pointer;border:1px solid var(--border)}
.controls input:checked+label{background:var(--secondary);color:#fff;font-weight:600;border-color:var(--secondary)}
.controls input:focus-visible+label{outline:2px solid var(--link);outline-offset:2px}
main{max-width:80rem;margin:0 auto;padding:1.5rem 1rem 4rem}
h1,.display{font-weight:800;letter-spacing:var(--tracking);line-height:1.1;margin:0}
h1{font-size:1.875rem}
.lead{color:var(--muted);max-width:48rem}
.section-title{margin:3rem 0 1rem;font-family:var(--eyebrow-font);font-size:.875rem;font-weight:600;letter-spacing:.1em;color:var(--eyebrow);text-transform:uppercase}
.section-title::before{content:"";display:inline-block;width:var(--eyebrow-marker);height:.25rem;margin-inline-end:calc(var(--eyebrow-marker) / 2);border-radius:.375rem;background:var(--secondary);vertical-align:middle}
.about{display:none;max-width:48rem;color:var(--muted)}
.about ul{padding-left:1.25rem}
.about strong{color:var(--primary)}
.badge{display:inline-flex;align-items:center;max-width:100%;border:1px solid var(--be,var(--badge-edge));border-radius:.375rem;padding:.125rem .625rem;font-size:.75rem;line-height:1rem;font-weight:600;letter-spacing:.025em;text-transform:uppercase;overflow-wrap:anywhere;color:#fff;background:linear-gradient(180deg,var(--bt,var(--badge)),var(--bb,var(--badge)));box-shadow:inset 0 1px 0 rgb(255 255 255 / .16),0 1px 2px rgb(0 0 0 / .25)}
.badge-link{display:inline-flex;align-items:center;border-radius:.375rem;text-decoration:none}
.badge-link:hover .badge{filter:brightness(.9)}
@media (any-pointer:coarse){.badge-link{min-height:2.75rem;margin:-.625rem 0}}
.bands{display:grid;gap:1rem}
.title-band{border:1px solid var(--border);border-radius:var(--radius-card);background:var(--well);background:var(--band-fill);overflow:hidden}
.band-inner{padding:1.5rem 1rem}
.note-title{font-size:1.875rem;overflow-wrap:break-word;max-width:56rem}
.meta{margin:.75rem 0 0;display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;font-size:.875rem;color:var(--muted)}
.note-list{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}
.card-link{display:block;height:100%;padding:var(--card-pad);border:1px solid var(--border);border-radius:var(--radius-card);background:var(--surface);background:var(--card-fill);box-shadow:var(--shadow-card);color:var(--primary);text-decoration:none}
.row-title{font-weight:600;overflow-wrap:break-word}
.row-meta{margin-top:.5rem;display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .75rem;font-size:.875rem;color:var(--muted)}
.family{margin-bottom:1.5rem}
.family-title{margin:0 0 .75rem;font-size:1rem;font-weight:700}
.badge-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(9.25rem,1fr));gap:.5rem}
.badge-grid li{display:flex;flex-direction:column;align-items:flex-start;gap:.375rem;padding:.75rem;border:1px solid var(--border);border-radius:var(--radius-control);background:var(--surface);min-width:0}
code{font-family:${MONO};font-size:.75rem;color:var(--muted);overflow-wrap:anywhere}
.contrast{display:none}
.table-wrap{max-width:100%;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:.875rem;background:var(--surface);border-radius:var(--radius-control)}
th,td{text-align:left;padding:.5rem .375rem;border-bottom:1px solid var(--border);vertical-align:middle}
th{font-weight:600;color:var(--muted);font-size:.75rem;text-transform:uppercase;letter-spacing:.05em}
.contrast td:first-child{width:55%}
td small{display:block;color:var(--muted);font-size:.75rem}
td.fail{color:var(--fail);font-weight:700}
td.fail::before{content:"✕ "}
.summary td{white-space:nowrap}
.count{color:var(--muted)}
.count strong{color:var(--primary)}
.legend{color:var(--muted);font-size:.875rem}
@media (min-width:40rem){
main{padding:2rem 1.5rem 4rem}
h1{font-size:2.25rem}
.note-title{font-size:3rem}
.band-inner{padding:1.5rem}
.note-list{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (min-width:64rem){.note-list{grid-template-columns:repeat(3,minmax(0,1fr))}}
`

function failColors(): string {
    // The mark of a failed pair: the danger token of the theme.
    return [
        `${on('aurora', 'dark')},${on('signal', 'dark')}{--fail:#fca5a5}`,
        `${on('aurora', 'light')},${on('signal', 'light')}{--fail:#b91c1c}`
    ].join('\n')
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prototype: a color per note type (issue 140)</title>
<style>${STYLE}
${themeCss()}
${failColors()}
${badgeCss()}
</style>
</head>
<body>
<form class="controls" aria-label="Choose what the page shows">
<fieldset class="group" style="border:0;margin:0;padding:0"><legend class="group-name" style="float:left">Theme</legend>${radios('theme', THEME_NAMES, ['Aurora', 'Signal'], 'aurora')}</fieldset>
<fieldset class="group" style="border:0;margin:0;padding:0"><legend class="group-name" style="float:left">Mode</legend>${radios('mode', MODE_NAMES, ['Dark', 'Light'], 'dark')}</fieldset>
<fieldset class="group" style="border:0;margin:0;padding:0"><legend class="group-name" style="float:left">Way</legend>${radios('way', WAY_NAMES, ['A', 'B', 'C', 'Now'], 'a')}</fieldset>
</form>
<main>
<h1 class="display">A color per note type</h1>
<p class="lead">Issue 140. Choose a theme, a mode and a way at the top. The badge keeps its text label: the color is a second signal only. A and B are hand picked; C is made from the name of the type. "Now" is the badge of the site today.</p>
<div class="about about-a"><p><strong>A: a color per family.</strong> One hand-picked hue and chroma per family; the lightness is lowered until the white text passes AA, and the edge moves until it passes 3:1 on every surface.</p><ul>${families()}</ul></div>
<div class="about about-b"><p><strong>B: a color per type.</strong> A hand-picked hue and chroma for each type, in the hue zone of its family (see A), with the chroma that alternates between neighbors. Same lightness rule as A. A type that is not in the table takes the color of the others.</p></div>
<div class="about about-c"><p><strong>C: a hue from a hash.</strong> Hue = FNV-1a hash of the canonical name, modulo 360. Fixed lightness and chroma per theme and mode (${levelsText}); the chroma goes down when the color is out of the sRGB gamut. Nothing is tuned: the table shows the result as it is. A new type gets a color with no change.</p></div>
<div class="about about-now"><p><strong>Now.</strong> The one color of the site today, for comparison.</p></div>

<h2 class="section-title">Title band of a note page</h2>
<div class="bands">${BANDS.map(([a, b, c, d]) => titleBand(a, b, c, d)).join('\n')}</div>

<h2 class="section-title">A recent list</h2>
${list()}

<h2 id="grid" class="section-title">Every note type</h2>
${grid()}

<h2 class="section-title">Contrast (WCAG 2)</h2>
<p class="legend">Text on fill: white text on the lighter end of the fill gradient, at least 4.5. Edge on surface: the 1 px edge on the worst of background, surface, surface elevated, well and glow, at least 3 (the edge carries the shape of the badge). ✕ marks a pair under the limit.</p>
${tables()}
<h3 class="family-title" style="margin-top:2rem">Pass counts, every theme and mode</h3>
${summary()}
</main>
</body>
</html>
`

writeFileSync(join(import.meta.dirname, 'index.html'), html)
for (const way of WAY_NAMES) {
    const counts = THEME_NAMES.flatMap((theme) =>
        MODE_NAMES.map((mode) => {
            const c = countOf(way, theme, mode)
            return `${theme} ${mode} ${String(c.pass)}/${String(c.total)}`
        })
    ).join(', ')
    console.warn(`${way}: ${counts}`)
}
