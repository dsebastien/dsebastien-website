import {
    fileName,
    linesOf,
    messageOf,
    numberMark,
    paintOf,
    pngLimits,
    pngSize,
    xml,
    type Format,
    type Outcome,
    type Paint,
    type PngSize,
    type Size,
    type Way,
    type Word
} from './export-rules.ts'

// The picture of a whole canvas, to copy or to download (prototype of issue
// 82, decision D29). The page loads this file when a reader opens the menu
// of the pictures.
//
// The picture is a second drawing of the board, in plain SVG: the cards of
// the board are HTML in `foreignObject`, which no other program opens and
// which stops Safari from making a PNG. So this file reads the board as the
// browser laid it out, in the theme and the mode of the reader, and writes
// every line of text as a `text` element at its measured place and width,
// every fill and border as a rectangle, and every image as data inside the
// file. It reads only what the page shows: a card of a note that is not
// published is in the picture what it is on the board, a box with one
// sentence.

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
function paint(color: string): Paint | undefined {
    if (scratch === null || color === 'none' || color === '') return undefined
    scratch.fillStyle = '#000000'
    scratch.fillStyle = color
    const read = paintOf(scratch.fillStyle)
    if (read !== undefined || /^(?:rgba?|#|color\(srgb)/u.test(scratch.fillStyle)) return read
    // A color of another space (`oklab()`, of a mix): one pixel of it says what it is in sRGB.
    scratch.clearRect(0, 0, 1, 1)
    scratch.fillRect(0, 0, 1, 1)
    const [red = 0, green = 0, blue = 0, alpha = 0] = scratch.getImageData(0, 0, 1, 1).data
    return paintOf(
        `rgba(${String(red)}, ${String(green)}, ${String(blue)}, ${String(alpha / 255)})`
    )
}

function painted(kind: 'fill' | 'stroke', color: string, more = 1): Attributes {
    const found = paint(color)
    if (found === undefined) return { [kind]: 'none' }
    const opacity = found.opacity * more
    return {
        [kind]: found.color,
        ...(opacity < 1 ? { [`${kind}-opacity`]: rounded(opacity) } : {})
    }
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
        ...(style.fontWeight === '400' ? {} : { 'font-weight': style.fontWeight }),
        ...(style.fontStyle === 'normal' ? {} : { 'font-style': style.fontStyle })
    }
}

const SHAPES = new Set(['g', 'rect', 'path', 'text', 'circle', 'ellipse', 'line'])
const GEOMETRY = ['x', 'y', 'width', 'height', 'rx', 'cx', 'cy', 'r', 'd', 'x1', 'y1', 'x2', 'y2']

/** A shape of the board (a group, an edge, a label, the frame of a card) with its look written in it. */
function shape(element: Element): string {
    const name = element.tagName.toLowerCase()
    if (!SHAPES.has(name)) return ''
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return ''
    const attributes: Record<string, string | number | undefined> = {}
    for (const key of GEOMETRY) {
        const value = element.getAttribute(key)
        if (value !== null) attributes[key] = value
    }
    if (name === 'g') {
        return tag('g', attributes, [...element.children].map(shape).join(''))
    }
    Object.assign(attributes, painted('fill', style.fill, Number(style.fillOpacity)))
    const stroke = painted('stroke', style.stroke, Number(style.strokeOpacity))
    if (stroke['stroke'] !== 'none') {
        Object.assign(attributes, stroke, {
            'stroke-width': rounded(parseFloat(style.strokeWidth)),
            ...(style.strokeDasharray === 'none'
                ? {}
                : { 'stroke-dasharray': style.strokeDasharray }),
            ...(style.strokeLinecap === 'butt' ? {} : { 'stroke-linecap': style.strokeLinecap }),
            ...(style.strokeLinejoin === 'miter' ? {} : { 'stroke-linejoin': style.strokeLinejoin })
        })
    }
    if (name === 'text') {
        Object.assign(attributes, letters(style), {
            'text-anchor': element.getAttribute('text-anchor') ?? undefined,
            // `dominant-baseline` is not read by every program: the same place, as a shift.
            'dy': element.getAttribute('dominant-baseline') === 'middle' ? '0.35em' : undefined
        })
        const content = xml(element.textContent)
        if (style.paintOrder === 'normal' || attributes['stroke'] === undefined) {
            return tag('text', attributes, content)
        }
        // A halo behind the letters (`paint-order: stroke`): not every program
        // knows the order, so the halo is a text of its own under the letters.
        const {
            stroke,
            'stroke-width': strokeWidth,
            'stroke-linejoin': join,
            ...plain
        } = attributes
        return (
            tag(
                'text',
                {
                    ...plain,
                    'fill': 'none',
                    'fill-opacity': undefined,
                    stroke,
                    'stroke-width': strokeWidth,
                    'stroke-linejoin': join
                },
                content
            ) +
            tag(
                'text',
                { ...plain, 'stroke-opacity': undefined, 'stroke-linecap': undefined },
                content
            )
        )
    }
    return tag(name, attributes)
}

function dataOf(blob: Blob): Promise<string> {
    return new Promise((done, failed) => {
        const reader = new FileReader()
        reader.addEventListener('load', () => {
            done(typeof reader.result === 'string' ? reader.result : '')
        })
        reader.addEventListener('error', () => {
            failed(new Error('the file cannot be read'))
        })
        reader.readAsDataURL(blob)
    })
}

/** Above this many characters of data, an image with no transparency is written as a JPEG. */
const HEAVY = 300_000

/**
 * An image of a card as data, at the size that the picture needs: two pixels
 * for each pixel of its box on the canvas. A large photo or screenshot is
 * drawn smaller, and as a JPEG when it is heavy and has no transparency, so
 * the file stays light; an SVG image becomes a PNG, because not every program
 * draws an SVG that is inside an SVG.
 */
async function fitted(blob: Blob, width: number, height: number): Promise<string> {
    const address = URL.createObjectURL(blob)
    try {
        const image = new Image()
        image.src = address
        await image.decode()
        // The whole image, at its own shape, inside two times its box.
        const ratio = Math.min((width * 2) / image.naturalWidth, (height * 2) / image.naturalHeight)
        const vector = blob.type.includes('svg')
        const light = blob.type === 'image/jpeg' || blob.size < HEAVY * 0.75
        if (!vector && ratio >= 0.9 && light) return await dataOf(blob)
        const scale = vector ? ratio : Math.min(1, ratio)
        const surface = document.createElement('canvas')
        surface.width = Math.max(1, Math.round(image.naturalWidth * scale))
        surface.height = Math.max(1, Math.round(image.naturalHeight * scale))
        const context = surface.getContext('2d', { willReadFrequently: true })
        if (context === null) return await dataOf(blob)
        context.drawImage(image, 0, 0, surface.width, surface.height)
        if (blob.type === 'image/jpeg') return surface.toDataURL('image/jpeg', 0.85)
        const png = surface.toDataURL('image/png')
        if (png.length < HEAVY) return png
        const pixels = context.getImageData(0, 0, surface.width, surface.height).data
        for (let index = 3; index < pixels.length; index += 4 * 7) {
            if ((pixels[index] ?? 255) < 255) return png
        }
        return surface.toDataURL('image/jpeg', 0.85)
    } finally {
        URL.revokeObjectURL(address)
    }
}

/** The content of one card, drawn again from the places that the browser gave it. */
function cardContent(
    card: HTMLElement,
    box: SVGForeignObjectElement
): (string | Promise<string>)[] {
    const screen = box.getBoundingClientRect()
    const left = box.x.baseVal.value
    const top = box.y.baseVal.value
    // The board can be at any zoom: one pixel of the screen is this many pixels of the canvas.
    const ratio = box.width.baseVal.value / screen.width
    const x = (value: number): number => rounded(left + (value - screen.left) * ratio)
    const y = (value: number): number => rounded(top + (value - screen.top) * ratio)
    const length = (value: number): number => rounded(value * ratio)
    const parts: (string | Promise<string>)[] = []
    const rectangle = (place: DOMRect, more: Attributes): string =>
        tag('rect', {
            x: x(place.left),
            y: y(place.top),
            width: length(place.width),
            height: length(place.height),
            ...more
        })

    /** The fill and the borders of an element: one rectangle for each. */
    const surface = (element: Element, style: CSSStyleDeclaration): void => {
        const fill = paint(style.backgroundColor)
        const radius = parseFloat(style.borderTopLeftRadius)
        const corner = radius > 0 ? { rx: rounded(radius) } : {}
        const places = style.display.startsWith('inline')
            ? [...element.getClientRects()]
            : [element.getBoundingClientRect()]
        for (const place of places) {
            if (place.width === 0 || place.height === 0) continue
            if (fill !== undefined) {
                parts.push(
                    rectangle(place, { ...painted('fill', style.backgroundColor), ...corner })
                )
            }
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
            if (same && first !== undefined && first.width > 0) {
                // One line around the element, in the middle of its border.
                parts.push(
                    tag('rect', {
                        'x': rounded(x(place.left) + first.width / 2),
                        'y': rounded(y(place.top) + first.width / 2),
                        'width': rounded(length(place.width) - first.width),
                        'height': rounded(length(place.height) - first.width),
                        ...corner,
                        'fill': 'none',
                        ...painted('stroke', first.color),
                        'stroke-width': rounded(first.width)
                    })
                )
                continue
            }
            for (const { side, width, color } of sides) {
                if (width === 0 || paint(color) === undefined) continue
                const wide = side === 'Top' || side === 'Bottom'
                parts.push(
                    tag('rect', {
                        x: side === 'Right' ? rounded(x(place.right) - width) : x(place.left),
                        y: side === 'Bottom' ? rounded(y(place.bottom) - width) : y(place.top),
                        width: wide ? length(place.width) : rounded(width),
                        height: wide ? rounded(width) : length(place.height),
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
        const place = item.getBoundingClientRect()
        if (['disc', 'circle', 'square'].includes(style.listStyleType)) {
            parts.push(
                tag('circle', {
                    cx: rounded(x(place.left) - size * 0.75),
                    cy: y((first.top + first.bottom) / 2),
                    r: rounded(size * 0.17),
                    ...painted('fill', color)
                })
            )
            return
        }
        const list = item.parentElement
        const start = list instanceof HTMLOListElement ? list.start : 1
        const index = [...(list?.children ?? [])]
            .filter((each) => each.tagName === 'LI')
            .indexOf(item)
        parts.push(
            tag(
                'text',
                {
                    'x': rounded(x(place.left) - size * 0.4),
                    'y': y(first.top + first.height * baselineOf(style)),
                    'text-anchor': 'end',
                    ...letters(style),
                    ...painted('fill', color)
                },
                xml(numberMark(start + index, style.listStyleType))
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
            const [place] = range.getClientRects()
            if (place === undefined || place.width === 0) continue
            words.push({
                text: match[0],
                left: place.left,
                right: place.right,
                top: place.top,
                bottom: place.bottom
            })
        }
        const upper = style.textTransform === 'uppercase'
        const link = parent.closest('a[href]')
        const look = {
            ...letters(style),
            ...painted('fill', style.color),
            ...(style.textDecorationLine.includes('underline')
                ? { 'text-decoration': 'underline' }
                : {}),
            ...(style.textDecorationLine.includes('line-through')
                ? { 'text-decoration': 'line-through' }
                : {})
        }
        const baseline = baselineOf(style)
        for (const line of linesOf(words)) {
            const written = tag(
                'text',
                {
                    x: x(line.left),
                    y: y(line.top + (line.bottom - line.top) * baseline),
                    // The width of the page: another font keeps the line in its place.
                    textLength: line.text.length > 1 ? length(line.right - line.left) : undefined,
                    ...look
                },
                xml(upper ? line.text.toUpperCase() : line.text)
            )
            parts.push(
                link instanceof HTMLAnchorElement
                    ? tag('a', { 'href': link.href, 'xlink:href': link.href }, written)
                    : written
            )
        }
    }

    /** An image of a card, as data inside the picture: the file opens with no network. */
    const image = (element: HTMLImageElement): void => {
        const place = element.getBoundingClientRect()
        if (place.width === 0 || place.height === 0) return
        const source = element.currentSrc === '' ? element.src : element.currentSrc
        parts.push(
            fetch(source)
                .then((answer) =>
                    answer.ok ? answer.blob() : Promise.reject(new Error('no image'))
                )
                .then((blob) => fitted(blob, length(place.width), length(place.height)))
                .then((data) =>
                    tag('image', {
                        'x': x(place.left),
                        'y': y(place.top),
                        'width': length(place.width),
                        'height': length(place.height),
                        // The older form of the address: every program reads it, and the data is written one time.
                        'xlink:href': data,
                        'preserveAspectRatio':
                            getComputedStyle(element).objectFit === 'cover'
                                ? 'xMidYMid slice'
                                : 'xMidYMid meet'
                    })
                )
                // An image that the page cannot read (another site) is a frame with its text.
                .catch(() =>
                    rectangle(place, {
                        'fill': 'none',
                        ...painted('stroke', getComputedStyle(element).color, 0.4),
                        'stroke-dasharray': '6 4'
                    })
                )
        )
    }

    const walk = (node: Node): void => {
        if (node instanceof Text) {
            text(node)
            return
        }
        if (!(node instanceof HTMLElement) || node.classList.contains('sr-only')) return
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return
        if (node instanceof HTMLImageElement) {
            image(node)
            return
        }
        if (node instanceof HTMLInputElement) {
            // A check box of a task: a square, and its mark.
            const place = node.getBoundingClientRect()
            const color = getComputedStyle(node.parentElement ?? node).color
            parts.push(
                rectangle(place, {
                    'rx': 2,
                    'fill': 'none',
                    ...painted('stroke', color, 0.7),
                    'stroke-width': 1.5
                })
            )
            if (node.checked) {
                const [l, t, w, h] = [
                    x(place.left),
                    y(place.top),
                    length(place.width),
                    length(place.height)
                ]
                parts.push(
                    tag('path', {
                        'd': `M ${String(rounded(l + w * 0.22))} ${String(rounded(t + h * 0.52))} L ${String(rounded(l + w * 0.43))} ${String(rounded(t + h * 0.73))} L ${String(rounded(l + w * 0.8))} ${String(rounded(t + h * 0.28))}`,
                        'fill': 'none',
                        ...painted('stroke', color),
                        'stroke-width': 1.8
                    })
                )
            }
            return
        }
        surface(node, style)
        if (style.display === 'list-item') marker(node, style)
        for (const child of node.childNodes) walk(child)
    }
    walk(card)
    return parts
}

/** The loaded font of the site, as data: the PNG is drawn with the letters of the page. */
async function fontRules(): Promise<string> {
    const rules: string[] = []
    const read = (list: CSSRuleList): void => {
        for (const rule of list) {
            if (rule instanceof CSSFontFaceRule) rules.push(rule.cssText)
            else if ('cssRules' in rule) read(rule.cssRules as CSSRuleList)
        }
    }
    for (const sheet of document.styleSheets) {
        try {
            read(sheet.cssRules)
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
    for (const rule of rules) {
        const family = /font-family:\s*["']?([^;"']+)/u.exec(rule)?.[1]?.trim() ?? ''
        const address = /url\(["']?([^"')]+)/u.exec(rule)?.[1]
        // The Latin part of each font that the page uses: the other parts stay with the reader.
        if (!used.has(family) || address === undefined || !/U\+0{0,3}0?-0{0,2}FF/iu.test(rule)) {
            continue
        }
        try {
            const data = await dataOf(await (await fetch(address)).blob())
            written.push(rule.replace(/url\(["']?[^"')]+["']?\)/u, `url(${data})`))
        } catch {
            // Without the font, the picture takes a font of the system.
        }
    }
    return written.join('')
}

/** The picture of the whole canvas, as the text of an SVG file. */
async function pictureOf(
    canvas: HTMLElement,
    withFonts: boolean
): Promise<{ svg: string; size: Size }> {
    const board = canvas.querySelector<HTMLElement>('[data-canvas-board]')
    const picture = canvas.querySelector<SVGSVGElement>('[data-canvas-picture]')
    const frame = (picture?.dataset['canvasFrame'] ?? '').split(' ').map(Number)
    const [left = 0, top = 0, width = 0, height = 0] = frame
    if (board === null || picture === null || !(width > 0 && height > 0)) {
        throw new Error('the board has no picture')
    }
    if (picture.getBoundingClientRect().width === 0) throw new Error('the board is not shown')
    const parts: (string | Promise<string>)[] = [
        tag('title', {}, xml(canvas.dataset['canvasTitle'] ?? 'Canvas')),
        tag('rect', {
            x: left,
            y: top,
            width,
            height,
            ...painted('fill', getComputedStyle(board).backgroundColor)
        })
    ]
    let cards = 0
    for (const layer of picture.children) {
        if (!layer.classList.contains('canvas-nodes')) {
            parts.push(shape(layer))
            continue
        }
        for (const node of layer.querySelectorAll('.canvas-node')) {
            const box = node.querySelector('foreignObject')
            const card = box === null ? null : box.querySelector<HTMLElement>('.canvas-card')
            for (const frameOfCard of node.querySelectorAll(':scope > rect')) {
                parts.push(shape(frameOfCard))
            }
            if (box === null || card === null) continue
            cards += 1
            const clip = `card-${String(cards)}`
            const place = {
                x: box.getAttribute('x') ?? 0,
                y: box.getAttribute('y') ?? 0,
                width: box.getAttribute('width') ?? 0,
                height: box.getAttribute('height') ?? 0
            }
            // What is longer than its card is cut, as on the board.
            parts.push(
                tag('clipPath', { id: clip }, tag('rect', { ...place, rx: 12 })),
                `<g clip-path="url(#${clip})">`,
                ...cardContent(card, box),
                '</g>'
            )
        }
    }
    const fonts = withFonts ? await fontRules() : ''
    const body = (await Promise.all(parts.map((part) => Promise.resolve(part)))).join('')
    return {
        svg: tag(
            'svg',
            {
                'xmlns': 'http://www.w3.org/2000/svg',
                'xmlns:xlink': 'http://www.w3.org/1999/xlink',
                'viewBox': `${String(left)} ${String(top)} ${String(width)} ${String(height)}`,
                width,
                height,
                'xml:space': 'preserve'
            },
            (fonts === '' ? '' : `<style>${xml(fonts)}</style>`) + body
        ),
        size: { width, height }
    }
}

/** The PNG of the picture, at a size that the browser can draw. */
async function pngOf(svg: string, size: PngSize): Promise<Blob> {
    const address = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    try {
        const image = new Image()
        image.src = address
        await image.decode()
        const surface = document.createElement('canvas')
        surface.width = size.width
        surface.height = size.height
        const context = surface.getContext('2d')
        if (context === null) throw new Error('no drawing surface')
        context.drawImage(image, 0, 0, size.width, size.height)
        const blob = await new Promise<Blob | null>((made) => {
            surface.toBlob(made, 'image/png')
        })
        if (blob === null) throw new Error('the picture is too large')
        return blob
    } finally {
        URL.revokeObjectURL(address)
    }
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

async function exported(canvas: HTMLElement, way: Way, format: Format): Promise<Outcome> {
    const title = canvas.dataset['canvasTitle'] ?? 'canvas'
    const limits = pngLimits(matchMedia('(pointer: coarse)').matches)
    let size: PngSize | undefined
    /** The file of the picture. A PNG that the browser cannot draw is "too large". */
    const file = async (): Promise<Blob> => {
        const picture = await pictureOf(canvas, format === 'png')
        if (format === 'svg') return new Blob([picture.svg], { type: 'image/svg+xml' })
        size = pngSize(picture.size, limits)
        return pngOf(picture.svg, size)
    }
    if (way === 'download') {
        try {
            download(await file(), fileName(title, format))
        } catch {
            return format === 'png' ? { kind: 'too-large', format } : { kind: 'failed' }
        }
        return format === 'png' && size !== undefined
            ? { kind: 'downloaded-png', size }
            : { kind: 'downloaded-svg' }
    }
    // A copy needs the clipboard of a secure page (https, or this machine).
    if (!('clipboard' in navigator) || typeof ClipboardItem === 'undefined') {
        return { kind: 'no-clipboard', format }
    }
    // The picture is given as a promise, inside the press of the reader: Safari asks for that.
    const state = { made: true }
    const blob = file().catch((error: unknown) => {
        state.made = false
        throw error
    })
    try {
        if (format === 'png') {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
            return size === undefined ? { kind: 'failed' } : { kind: 'copied-png', size }
        }
        const source = blob.then(
            async (each) => new Blob([await each.text()], { type: 'text/plain' })
        )
        // An older browser has no `supports`: it copies no SVG picture either.
        const supports = (ClipboardItem as { supports?: (type: string) => boolean }).supports
        if (supports?.call(ClipboardItem, 'image/svg+xml') === true) {
            await navigator.clipboard.write([
                new ClipboardItem({ 'image/svg+xml': blob, 'text/plain': source })
            ])
            return { kind: 'copied-svg' }
        }
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': source })])
        return { kind: 'copied-svg-source' }
    } catch {
        if (state.made) return { kind: 'copy-refused', format }
        return format === 'png' ? { kind: 'too-large', format } : { kind: 'failed' }
    }
}

/** Copies or downloads the picture of a canvas, and gives the message for the reader. */
export async function exportCanvas(canvas: HTMLElement, way: Way, format: Format): Promise<string> {
    return messageOf(await exported(canvas, way, format))
}
