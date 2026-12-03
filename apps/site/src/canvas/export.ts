import {
    fileName,
    linesOf,
    messageOf,
    numberMark,
    paintOf,
    paintOfNumbers,
    pngLimits,
    pngSize,
    xml,
    type Format,
    type Outcome,
    type PngSize,
    type Way,
    type Word
} from './export-rules.ts'

// The picture of a whole canvas, to copy or to download (issue 170, D29,
// point 12 of "The build" of the canonical form). The script of the page
// (`board-loader.ts`) loads this module at the first press of the button of
// the pictures; it takes the button and the four choices.
//
// The picture is a second drawing of the board, in plain SVG: the cards of
// the board are HTML in `foreignObject`, which no other program opens and
// which stops Safari from making a PNG. So this module reads the board as the
// browser laid it out, near (the text of the cards, D22), in the theme and the
// mode of the reader, and writes each line of text at its measured place and
// width, each fill and border as a rectangle, and each image as data inside
// the file. It reads only what the page shows, and writes no link: a card of a
// note that is not published is the chip of the board.

type Attributes = Readonly<Record<string, string | number | undefined>>

function tag(name: string, attributes: Attributes, inner?: string): string {
    const written = Object.entries(attributes)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ` ${key}="${xml(String(value))}"`)
        .join('')
    return inner === undefined ? `<${name}${written}/>` : `<${name}${written}>${inner}</${name}>`
}

function rounded(value: number): number {
    return Math.round(value * 100) / 100
}

const scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true })

/** The paint of a computed color: a 2D canvas reads every form of a color of CSS. */
function paint(color: string): ReturnType<typeof paintOf> {
    if (scratch === null || color === 'none' || color === '') return undefined
    scratch.fillStyle = 'transparent'
    scratch.fillStyle = color
    const read = paintOf(scratch.fillStyle)
    if (read !== undefined || /^(?:rgba?|#|color\(srgb)/u.test(scratch.fillStyle)) return read
    // A color of another space (a mix in another space): one pixel of it says what it is in sRGB.
    scratch.clearRect(0, 0, 1, 1)
    scratch.fillRect(0, 0, 1, 1)
    const [red = 0, green = 0, blue = 0, alpha = 0] = scratch.getImageData(0, 0, 1, 1).data
    return paintOfNumbers(red, green, blue, alpha / 255)
}

function painted(kind: 'fill' | 'stroke', color: string, more = 1): Attributes {
    const found = paint(color)
    if (found === undefined) return { [kind]: 'none' }
    const opacity = found.opacity * more
    return { [kind]: found.color, [`${kind}-opacity`]: opacity < 1 ? rounded(opacity) : undefined }
}

const ascents = new Map<string, number>()

/** Where the baseline of a font is in the box of a line of its text: from 0 (the top) to 1. */
function baselineOf(style: CSSStyleDeclaration): number {
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    let ratio = ascents.get(font)
    if (ratio === undefined) {
        ratio = 0.8
        if (scratch !== null) {
            scratch.font = font
            const measure = scratch.measureText('Hg')
            const height = measure.fontBoundingBoxAscent + measure.fontBoundingBoxDescent
            if (height > 0) ratio = measure.fontBoundingBoxAscent / height
        }
        ascents.set(font, ratio)
    }
    return ratio
}

/** The attributes of the letters of an element. */
function letters(style: CSSStyleDeclaration): Attributes {
    return {
        'font-family': style.fontFamily.replaceAll('"', "'"),
        'font-size': rounded(parseFloat(style.fontSize)),
        'font-weight': style.fontWeight === '400' ? undefined : style.fontWeight,
        'font-style': style.fontStyle === 'normal' ? undefined : style.fontStyle
    }
}

const SHAPES = new Set([
    'g',
    'rect',
    'path',
    'text',
    'circle',
    'ellipse',
    'line',
    'polygon',
    'polyline'
])
const GEOMETRY = [
    'x',
    'y',
    'width',
    'height',
    'rx',
    'ry',
    'cx',
    'cy',
    'r',
    'd',
    'x1',
    'y1',
    'x2',
    'y2',
    'points',
    'transform'
]

/** A shape of the board or of a diagram, with its look written in it. */
function shape(element: Element | null): string {
    const name = element?.tagName.toLowerCase() ?? ''
    if (element === null || !SHAPES.has(name)) return ''
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return ''
    const attributes: Record<string, string | number | undefined> = {}
    for (const key of GEOMETRY) attributes[key] = element.getAttribute(key) ?? undefined
    if (name === 'g') return tag('g', attributes, [...element.children].map(shape).join(''))
    // The image behind a group fills its box from a pattern of this file (issue 179).
    const fill = element.getAttribute('fill') ?? ''
    Object.assign(
        attributes,
        fill.startsWith('url(#') ? { fill } : painted('fill', style.fill, Number(style.fillOpacity))
    )
    const stroke = painted('stroke', style.stroke, Number(style.strokeOpacity))
    if (stroke['stroke'] !== 'none') {
        Object.assign(attributes, stroke, {
            'stroke-width': rounded(parseFloat(style.strokeWidth)),
            'stroke-dasharray': style.strokeDasharray === 'none' ? undefined : style.strokeDasharray
        })
    }
    if (name !== 'text') return tag(name, attributes)
    const middle = /^(?:middle|central)$/u.test(element.getAttribute('dominant-baseline') ?? '')
    return tag(
        'text',
        {
            ...attributes,
            ...letters(style),
            'text-anchor': element.getAttribute('text-anchor') ?? undefined,
            // `dominant-baseline` is not read by every program: the same place, as a shift.
            'dy': middle ? '0.35em' : undefined
        },
        xml(element.textContent)
    )
}

function dataOf(blob: Blob): Promise<string> {
    return new Promise((done, failed) => {
        const reader = new FileReader()
        reader.onload = () => {
            done(reader.result as string)
        }
        reader.onerror = failed
        reader.readAsDataURL(blob)
    })
}

/** A picture from a `data:` address: the policy of the pages allows no `blob:` image. */
async function decoded(data: string): Promise<HTMLImageElement> {
    const image = new Image()
    image.src = data
    await image.decode()
    return image
}

/** Above this many characters of data, an image with no transparency is written as a JPEG. */
const HEAVY = 300_000

/**
 * An image as data, at the size that the picture needs: two pixels for each
 * unit of its box at most. A large photo is drawn smaller, and as a JPEG when
 * it is heavy and has no transparency; an SVG image becomes a PNG, as not
 * every program draws an SVG that is inside an SVG.
 */
async function fitted(blob: Blob, width: number, height: number): Promise<string> {
    const data = await dataOf(blob)
    const image = await decoded(data)
    // An SVG image with no size of its own is drawn at the size of its box.
    const natural = { width: image.naturalWidth || width, height: image.naturalHeight || height }
    const ratio = Math.min((width * 2) / natural.width, (height * 2) / natural.height)
    const vector = blob.type.includes('svg')
    if (!vector && ratio >= 0.9 && (blob.type === 'image/jpeg' || data.length < HEAVY)) return data
    const surface = document.createElement('canvas')
    const scale = vector ? ratio : Math.min(1, ratio)
    surface.width = Math.max(1, Math.round(natural.width * scale))
    surface.height = Math.max(1, Math.round(natural.height * scale))
    const context = surface.getContext('2d', { willReadFrequently: true })
    if (context === null) return data
    context.drawImage(image, 0, 0, surface.width, surface.height)
    const png = surface.toDataURL('image/png')
    if (png.length < HEAVY) return png
    const pixels = context.getImageData(0, 0, surface.width, surface.height).data
    for (let index = 3; index < pixels.length; index += 28) {
        if ((pixels[index] ?? 255) < 255) return png
    }
    return surface.toDataURL('image/jpeg', 0.85)
}

/** One picture in the making: its parts, and the images of other sites and of this site that are not in it. */
interface Making {
    readonly parts: (string | Promise<string>)[]
    missing: number
    lost: number
}

/** The time that an image has to load, and its file to be read (a reading). */
const WAIT = 10_000

/**
 * An image of the page as data inside the picture, so that the file loads
 * nothing; an image that the page cannot read (of another site: the policy
 * lets it read the site only), and one of this site that did not load or
 * answer in time, is a dashed frame, and is counted apart.
 */
function imageOf(
    making: Making,
    address: string,
    width: number,
    height: number,
    written: (data: string) => string,
    frame: string,
    loaded = true
): void {
    const own = new URL(address, location.href).origin === location.origin
    making.parts.push(
        (loaded
            ? fetch(address, { signal: AbortSignal.timeout(WAIT) })
            : Promise.reject(new Error(address))
        )
            .then((answer) => (answer.ok ? answer.blob() : Promise.reject(new Error(address))))
            .then((blob) => fitted(blob, width, height))
            .then(written, () => {
                if (own) making.lost += 1
                else making.missing += 1
                return frame
            })
    )
}

/** The content of one card, drawn again from the places that the browser gave it. */
function cardContent(making: Making, card: Element, box: SVGForeignObjectElement): void {
    const { parts } = making
    const screen = box.getBoundingClientRect()
    const left = box.x.baseVal.value
    const top = box.y.baseVal.value
    // The board can be at any zoom: one pixel of the screen is this many units of the canvas.
    const ratio = box.width.baseVal.value / screen.width
    const x = (value: number): number => rounded(left + (value - screen.left) * ratio)
    const y = (value: number): number => rounded(top + (value - screen.top) * ratio)
    const length = (value: number): number => rounded(value * ratio)
    const place = (at: DOMRect): Attributes => ({
        x: x(at.left),
        y: y(at.top),
        width: length(at.width),
        height: length(at.height)
    })

    /** The fill and the borders of an element: one rectangle for each. */
    const surface = (element: Element, style: CSSStyleDeclaration): void => {
        const corner =
            parseFloat(style.borderTopLeftRadius) > 0 ? style.borderTopLeftRadius : undefined
        const sides = (['Top', 'Right', 'Bottom', 'Left'] as const).map((side) => ({
            side,
            width:
                style[`border${side}Style`] === 'none'
                    ? 0
                    : parseFloat(style[`border${side}Width`]),
            color: style[`border${side}Color`]
        }))
        const [first] = sides
        const same = sides.every(
            (each) => each.width === first?.width && each.color === first.color
        )
        const boxes = style.display.startsWith('inline')
            ? [...element.getClientRects()]
            : [element.getBoundingClientRect()]
        for (const at of boxes) {
            if (at.width === 0 || at.height === 0) continue
            if (paint(style.backgroundColor) !== undefined) {
                parts.push(
                    tag('rect', {
                        ...place(at),
                        rx: corner && rounded(parseFloat(corner)),
                        ...painted('fill', style.backgroundColor)
                    })
                )
            }
            if (same && first !== undefined && first.width > 0) {
                // One line around the element, in the middle of its border.
                const half = first.width / 2
                parts.push(
                    tag('rect', {
                        'x': rounded(x(at.left) + half),
                        'y': rounded(y(at.top) + half),
                        'width': rounded(length(at.width) - first.width),
                        'height': rounded(length(at.height) - first.width),
                        'rx': corner && rounded(parseFloat(corner)),
                        'fill': 'none',
                        ...painted('stroke', first.color),
                        'stroke-width': rounded(first.width)
                    })
                )
                continue
            }
            for (const { side, width, color } of sides) {
                if (width === 0 || paint(color) === undefined) continue
                const across = side === 'Top' || side === 'Bottom'
                parts.push(
                    tag('rect', {
                        x: side === 'Right' ? rounded(x(at.right) - width) : x(at.left),
                        y: side === 'Bottom' ? rounded(y(at.bottom) - width) : y(at.top),
                        width: across ? length(at.width) : rounded(width),
                        height: across ? rounded(width) : length(at.height),
                        ...painted('fill', color)
                    })
                )
            }
        }
    }

    /** The mark of an item of a list: a dot or a number, before its first line. */
    const marker = (item: Element, style: CSSStyleDeclaration): void => {
        if (style.listStyleType === 'none') return
        const lines = document.createRange()
        lines.selectNodeContents(item)
        const [first] = lines.getClientRects()
        if (first === undefined) return
        const size = parseFloat(style.fontSize)
        const color = getComputedStyle(item, '::marker').color
        const at = item.getBoundingClientRect()
        if (['disc', 'circle', 'square'].includes(style.listStyleType)) {
            parts.push(
                tag('circle', {
                    cx: rounded(x(at.left) - size * 0.75),
                    cy: y((first.top + first.bottom) / 2),
                    r: rounded(size * 0.17),
                    ...painted('fill', color)
                })
            )
            return
        }
        const list = item.parentElement
        const index = [...(list?.children ?? [])]
            .filter((each) => each.tagName === 'LI')
            .indexOf(item)
        parts.push(
            tag(
                'text',
                {
                    'x': rounded(x(at.left) - size * 0.4),
                    'y': y(first.top + first.height * baselineOf(style)),
                    'text-anchor': 'end',
                    ...letters(style),
                    ...painted('fill', color)
                },
                xml(
                    numberMark(
                        (list instanceof HTMLOListElement ? list.start : 1) + index,
                        style.listStyleType
                    )
                )
            )
        )
    }

    /** A text of the page: one `text` element for each line that the browser made of it. */
    const text = (node: Text): void => {
        const parent = node.parentElement
        if (parent === null || node.data.trim() === '') return
        const style = getComputedStyle(parent)
        const range = document.createRange()
        const words: Word[] = []
        for (const match of node.data.matchAll(/\S+/gu)) {
            range.setStart(node, match.index)
            range.setEnd(node, match.index + match[0].length)
            const [at] = range.getClientRects()
            if (at === undefined || at.width === 0) continue
            words.push({
                text: match[0],
                left: at.left,
                right: at.right,
                top: at.top,
                bottom: at.bottom
            })
        }
        const decoration = style.textDecorationLine
        const look = {
            ...letters(style),
            ...painted('fill', style.color),
            'text-decoration': decoration === 'none' ? undefined : decoration
        }
        const baseline = baselineOf(style)
        for (const line of linesOf(words)) {
            parts.push(
                tag(
                    'text',
                    {
                        x: x(line.left),
                        y: y(line.top + (line.bottom - line.top) * baseline),
                        // The width of the page: another font keeps the line in its place.
                        textLength:
                            line.text.length > 1 ? length(line.right - line.left) : undefined,
                        ...look
                    },
                    xml(style.textTransform === 'uppercase' ? line.text.toUpperCase() : line.text)
                )
            )
        }
    }

    /** An image of a card, as data inside the picture. */
    const image = (element: HTMLImageElement): void => {
        const at = element.getBoundingClientRect()
        // An image that did not load is counted, also with no size.
        const loaded = element.naturalWidth > 0
        if (loaded && (at.width === 0 || at.height === 0)) return
        const fit = getComputedStyle(element).objectFit === 'cover' ? 'slice' : 'meet'
        imageOf(
            making,
            element.currentSrc === '' ? element.src : element.currentSrc,
            length(at.width),
            length(at.height),
            (data) =>
                tag('image', {
                    ...place(at),
                    'xlink:href': data,
                    'preserveAspectRatio': `xMidYMid ${fit}`
                }),
            tag('rect', {
                ...place(at),
                'fill': 'none',
                ...painted('stroke', getComputedStyle(element).color, 0.4),
                'stroke-dasharray': '6 4'
            }),
            loaded
        )
    }

    /** A diagram of a card: its shapes again, in a box of its own at its place. */
    const diagram = (svg: SVGSVGElement): void => {
        parts.push(
            tag(
                'svg',
                {
                    ...place(svg.getBoundingClientRect()),
                    viewBox: svg.getAttribute('viewBox') ?? undefined,
                    preserveAspectRatio: svg.getAttribute('preserveAspectRatio') ?? undefined
                },
                [...svg.children].map(shape).join('')
            )
        )
    }

    const walk = (node: Node): void => {
        if (node instanceof Text) {
            text(node)
            return
        }
        if (!(node instanceof Element) || node.classList.contains('sr-only')) return
        if (node instanceof SVGElement) {
            if (node instanceof SVGSVGElement) diagram(node)
            return
        }
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return
        if (node instanceof HTMLImageElement) {
            image(node)
            return
        }
        if (node instanceof HTMLInputElement) {
            // A check box of a task: a square, and its mark.
            const at = node.getBoundingClientRect()
            const color = getComputedStyle(node.parentElement ?? node).color
            parts.push(
                tag('rect', {
                    ...place(at),
                    'rx': 2,
                    'fill': 'none',
                    ...painted('stroke', color, 0.7),
                    'stroke-width': 1.5
                })
            )
            if (node.checked) {
                const point = (across: number, down: number): string =>
                    `${String(rounded(x(at.left + at.width * across)))} ${String(rounded(y(at.top + at.height * down)))}`
                parts.push(
                    tag('path', {
                        'd': `M${point(0.22, 0.52)}L${point(0.43, 0.73)}L${point(0.8, 0.28)}`,
                        'fill': 'none',
                        ...painted('stroke', color),
                        'stroke-width': 1.8
                    })
                )
            }
            return
        }
        // A formula (MathML) is its text at the places of its parts.
        surface(node, style)
        if (style.display === 'list-item') marker(node, style)
        for (const child of node.childNodes) walk(child)
    }
    walk(card)
}

/** The image behind a group (issue 179): its pattern, with the image as data. */
function patternOf(making: Making, pattern: Element): void {
    const image = pattern.querySelector('image')
    const width = Number(image?.getAttribute('width'))
    const height = Number(image?.getAttribute('height'))
    const attributes: Record<string, string | undefined> = {}
    for (const key of ['id', 'patternUnits', 'x', 'y', 'width', 'height']) {
        attributes[key] = pattern.getAttribute(key) ?? undefined
    }
    imageOf(
        making,
        image?.getAttribute('href') ?? '',
        width,
        height,
        (data) =>
            tag(
                'pattern',
                attributes,
                tag('image', {
                    width,
                    height,
                    'preserveAspectRatio': image?.getAttribute('preserveAspectRatio') ?? undefined,
                    'xlink:href': data
                })
            ),
        tag('pattern', attributes, '')
    )
}

/** The loaded font of the site, as data: the PNG is drawn with the letters of the page. */
async function fontRules(): Promise<string> {
    const rules: [CSSFontFaceRule, string][] = []
    const read = (list: CSSRuleList, base: string): void => {
        for (const rule of list) {
            if (rule instanceof CSSFontFaceRule) rules.push([rule, base])
            else if (rule instanceof CSSGroupingRule) read(rule.cssRules, base)
        }
    }
    for (const sheet of document.styleSheets) {
        try {
            read(sheet.cssRules, sheet.href ?? location.href)
        } catch {
            // A style sheet of another site cannot be read.
        }
    }
    const used = new Set(
        [...document.fonts]
            .filter((face) => face.status === 'loaded')
            .map((face) => face.family.replaceAll(/["']/gu, ''))
    )
    const written: string[] = []
    for (const [rule, base] of rules) {
        const text = rule.cssText
        const family = rule.style.getPropertyValue('font-family').replaceAll(/["']/gu, '').trim()
        const address = /url\(["']?([^"')]+)/u.exec(text)?.[1]
        // The Latin part of each font that the page uses: the other parts stay with the reader.
        if (!used.has(family) || address === undefined || !/U\+0{0,4}-0{0,2}FF\b/iu.test(text))
            continue
        try {
            const answer = await fetch(new URL(address, base), {
                signal: AbortSignal.timeout(WAIT)
            })
            const data = await dataOf(await answer.blob())
            written.push(text.replace(/url\([^)]+\)/u, `url(${data})`))
        } catch {
            // Without the font, the picture takes a font of the system.
        }
    }
    return written.join('')
}

/** The picture of the whole canvas, as the text of an SVG file. */
async function pictureOf(
    figure: HTMLElement,
    withFonts: boolean
): Promise<{ svg: string; width: number; height: number; missing: number; lost: number }> {
    const picture = figure.querySelector<SVGSVGElement>('[data-cv-picture]')
    const [left = 0, top = 0, width = 0, height = 0] = (
        picture?.getAttribute('data-cv-frame') ?? ''
    )
        .split(' ')
        .map(Number)
    if (
        picture === null ||
        !(width > 0 && height > 0) ||
        picture.getBoundingClientRect().width === 0
    ) {
        throw new Error('the board does not show')
    }
    // Every image of the board loads now: an image of a card loads lazily, and
    // the far view hides it. Each one has a time limit, so an export always ends.
    await Promise.all(
        [...picture.querySelectorAll('img')].map((image) => {
            image.loading = 'eager'
            return Promise.race([
                image.decode().catch(() => undefined),
                new Promise((done) => setTimeout(done, WAIT))
            ])
        })
    )
    // The ground: the color of the page that the reader sees behind the board.
    let under: Element | null = picture
    let ground: ReturnType<typeof paint>
    while (under !== null && !(ground = paint(getComputedStyle(under).backgroundColor))) {
        under = under.parentElement
    }
    const title = document.querySelector('[data-canvas-title]')?.textContent.trim() ?? ''
    const making: Making = {
        parts: [
            tag('title', {}, xml(title)),
            tag('rect', { x: left, y: top, width, height, fill: (ground ?? paint('white'))?.color })
        ],
        missing: 0,
        lost: 0
    }
    // Near for the time of this task: the text of the cards, which the reader
    // sees near (D22); the attributes are put back before the screen draws.
    const sides = [...picture.querySelectorAll('[data-cv-near],[data-cv-far]')]
    const kept = sides.map((side) => side.getAttribute('display'))
    for (const side of sides) {
        side.setAttribute('display', side.hasAttribute('data-cv-near') ? 'inline' : 'none')
    }
    // The selection of a card (issue 176) is a state of the page, not of the
    // canvas: no veil and no faint line in the picture, put back after it.
    const dimmed = [...picture.querySelectorAll<SVGElement>('[stroke-opacity]')]
    const looks = dimmed.map((one) => one.getAttribute('style'))
    for (const one of dimmed) one.style.cssText = 'stroke-opacity:1;fill-opacity:1'
    try {
        let cards = 0
        for (const layer of picture.children) {
            if (layer.tagName === 'pattern') {
                patternOf(making, layer)
                continue
            }
            const box = layer.querySelector(':scope > foreignObject')
            const card = box?.firstElementChild
            if (
                !layer.hasAttribute('data-cv-card') ||
                !(box instanceof SVGForeignObjectElement) ||
                card === null ||
                card === undefined
            ) {
                making.parts.push(shape(layer))
                continue
            }
            cards += 1
            const clip = `c${String(cards)}`
            const at = Object.fromEntries(
                ['x', 'y', 'width', 'height'].map((key): [string, string] => [
                    key,
                    box.getAttribute(key) ?? '0'
                ])
            )
            // What is longer than its card is cut, as on the board.
            making.parts.push(
                tag('clipPath', { id: clip }, tag('rect', { ...at, rx: 8 })),
                `<g clip-path="url(#${clip})">`
            )
            cardContent(making, card, box)
            making.parts.push('</g>', shape(layer.querySelector(':scope > rect')))
        }
    } finally {
        dimmed.forEach((one, index) => {
            one.style.cssText = looks[index] ?? ''
        })
        sides.forEach((side, index) => {
            const before = kept[index]
            if (before === null || before === undefined) side.removeAttribute('display')
            else side.setAttribute('display', before)
        })
    }
    const fonts = withFonts ? await fontRules() : ''
    const body = (await Promise.all(making.parts.map(async (part) => part))).join('')
    return {
        svg: tag(
            'svg',
            {
                'xmlns': 'http://www.w3.org/2000/svg',
                'xmlns:xlink': 'http://www.w3.org/1999/xlink',
                'viewBox': `${String(left)} ${String(top)} ${String(width)} ${String(height)}`,
                width,
                height
            },
            (fonts === '' ? '' : `<style>${xml(fonts)}</style>`) + body
        ),
        width,
        height,
        missing: making.missing,
        lost: making.lost
    }
}

/** The failure of a PNG whose size the browser cannot draw. */
const LARGE = new Error('too large')

/** The PNG of the picture, at a size that the browser can draw. */
async function pngOf(svg: string, size: PngSize): Promise<Blob> {
    const image = await decoded(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    const surface = document.createElement('canvas')
    surface.width = size.width
    surface.height = size.height
    const context = surface.getContext('2d')
    if (context === null) throw LARGE
    context.drawImage(image, 0, 0, size.width, size.height)
    const blob = await new Promise<Blob | null>((made) => {
        surface.toBlob(made, 'image/png')
    })
    if (blob === null) throw LARGE
    return blob
}

function download(blob: Blob, name: string): void {
    const address = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = address
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => {
        URL.revokeObjectURL(address)
    }, 60_000)
}

/** Makes the picture, and copies or downloads it. */
async function exported(figure: HTMLElement, way: Way, format: Format): Promise<Outcome> {
    const limits = pngLimits(matchMedia('(pointer: coarse)').matches)
    let size: PngSize | undefined
    let missing = 0
    let lost = 0
    /** The file of the picture. A PNG that the browser cannot draw is "too large". */
    const file = async (): Promise<Blob> => {
        const picture = await pictureOf(figure, format === 'png')
        missing = picture.missing
        lost = picture.lost
        if (format === 'svg') return new Blob([picture.svg], { type: 'image/svg+xml' })
        size = pngSize(picture, limits)
        return pngOf(picture.svg, size)
    }
    const done = (copied: boolean): Outcome =>
        format === 'svg' || size === undefined
            ? { kind: copied ? 'copied-svg' : 'downloaded-svg', missing, lost }
            : { kind: copied ? 'copied-png' : 'downloaded-png', size, missing, lost }
    // "Too large" only when the size is the cause.
    const failed = (error: unknown): Outcome => ({
        kind: error === LARGE ? 'too-large' : 'failed'
    })
    if (way === 'download') {
        try {
            download(
                await file(),
                fileName(document.querySelector('[data-canvas-title]')?.textContent ?? '', format)
            )
        } catch (error) {
            return failed(error)
        }
        return done(false)
    }
    // A copy needs the clipboard of a secure page (https, or this machine).
    if (!isSecureContext) return { kind: 'no-clipboard', format }
    if (!('clipboard' in navigator) || typeof ClipboardItem === 'undefined') {
        return { kind: 'no-copy', format }
    }
    // The picture is given as a promise, inside the press of the reader: Safari asks for that.
    const state: { error?: unknown } = {}
    const blob = file().catch((error: unknown) => {
        state.error = error
        throw error
    })
    try {
        if (format === 'png') {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
            return done(true)
        }
        const source = blob.then(
            async (each) => new Blob([await each.text()], { type: 'text/plain' })
        )
        // An older browser has no `supports`: it copies no SVG picture either.
        if ('supports' in ClipboardItem && ClipboardItem.supports('image/svg+xml')) {
            await navigator.clipboard.write([
                new ClipboardItem({ 'image/svg+xml': blob, 'text/plain': source })
            ])
            return done(true)
        }
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': source })])
        return { kind: 'copied-svg-source', missing, lost }
    } catch {
        return 'error' in state ? failed(state.error) : { kind: 'copy-refused', format }
    }
}

/**
 * Takes the button of the pictures of a board and its four choices: the
 * button opens and closes them, and a choice makes the picture and says in
 * the line under the bar what happened. The first press of the button, which
 * loaded this module, opens them.
 */
export function startExport(figure: HTMLElement): void {
    const button = figure.querySelector<HTMLElement>('[data-cv-pictures]')
    const menu = figure.querySelector<HTMLElement>('[data-cv-menu]')
    const line = figure.querySelector('[data-cv-status]')
    if (button === null || menu === null || line === null) return
    const open = (now: boolean): void => {
        menu.hidden = !now
        button.setAttribute('aria-expanded', String(now))
    }
    button.addEventListener('click', () => {
        open(menu.hidden)
    })
    // Escape closes the choices, and the focus goes back to their button.
    const escape = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        open(false)
        button.focus()
    }
    button.addEventListener('keydown', escape)
    menu.addEventListener('keydown', escape)
    let busy = false
    for (const choice of menu.querySelectorAll<HTMLButtonElement>('[data-cv-export]')) {
        choice.disabled = false
        choice.addEventListener('click', () => {
            if (busy) return
            busy = true
            const [way = 'download', format = 'svg'] = (choice.dataset['cvExport'] ?? '').split(' ')
            line.textContent = 'Making the picture…'
            void exported(figure, way as Way, format as Format)
                .catch((): Outcome => ({ kind: 'failed' }))
                .then((outcome) => {
                    line.textContent = messageOf(outcome)
                    busy = false
                })
        })
    }
    open(true)
}
