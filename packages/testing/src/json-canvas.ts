// A check of JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/), written from
// the specification and apart from the code of the site, so a test of the
// file of a canvas (issue 189) does not read it with the code under test. It
// runs in Bun and in Node (the UI tests): it imports nothing.

const NODE_TYPES = ['text', 'file', 'link', 'group']
const SIDES = ['top', 'right', 'bottom', 'left']
const ENDS = ['none', 'arrow']
const BACKGROUND_STYLES = ['cover', 'ratio', 'repeat']
/** A color: a preset from 1 to 6, or a hexadecimal color. */
const COLOR = /^(?:[1-6]|#[0-9a-fA-F]{6})$/u

/** The keys of each type of node, beside the keys of every node. */
const NODE_KEYS: Readonly<Record<string, readonly string[]>> = {
    text: ['text'],
    file: ['file', 'subpath'],
    link: ['url'],
    group: ['label', 'background', 'backgroundStyle']
}
const EVERY_NODE = ['id', 'type', 'x', 'y', 'width', 'height', 'color']
const EDGE_KEYS = [
    'id',
    'fromNode',
    'fromSide',
    'fromEnd',
    'toNode',
    'toSide',
    'toEnd',
    'color',
    'label'
]

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * What breaks JSON Canvas 1.0 in a text: an empty list when it is a valid
 * canvas. `strict` also refuses a key that the specification does not name.
 */
export function jsonCanvasFindings(text: string, strict = true): string[] {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        return ['the text is not JSON']
    }
    if (!isRecord(value)) return ['the canvas is not an object']
    const findings: string[] = []
    const nodes = value['nodes'] ?? []
    const edges = value['edges'] ?? []
    if (!Array.isArray(nodes)) findings.push('nodes is not a list')
    if (!Array.isArray(edges)) findings.push('edges is not a list')
    if (strict) {
        for (const key of Object.keys(value)) {
            if (key !== 'nodes' && key !== 'edges') findings.push(`a key that is no part: ${key}`)
        }
    }
    if (findings.length > 0) return findings
    const ids = new Set<string>()
    for (const [index, node] of (nodes as unknown[]).entries()) {
        const where = `node ${String(index)}`
        if (!isRecord(node)) {
            findings.push(`${where} is not an object`)
            continue
        }
        const type = node['type']
        if (typeof node['id'] !== 'string' || node['id'] === '') findings.push(`${where}: no id`)
        else if (ids.has(node['id'])) findings.push(`${where}: the id ${node['id']} is not unique`)
        else ids.add(node['id'])
        if (typeof type !== 'string' || !NODE_TYPES.includes(type)) {
            findings.push(`${where}: the type ${String(type)} is not a type of node`)
            continue
        }
        for (const key of ['x', 'y', 'width', 'height']) {
            if (!Number.isInteger(node[key])) findings.push(`${where}: ${key} is not an integer`)
        }
        if (
            node['color'] !== undefined &&
            (typeof node['color'] !== 'string' || !COLOR.test(node['color']))
        ) {
            findings.push(`${where}: the color is not a color`)
        }
        const required = { text: 'text', file: 'file', link: 'url' }[type]
        if (required !== undefined && typeof node[required] !== 'string') {
            findings.push(`${where}: ${required} is not a text`)
        }
        for (const key of ['subpath', 'label', 'background']) {
            if (node[key] !== undefined && typeof node[key] !== 'string') {
                findings.push(`${where}: ${key} is not a text`)
            }
        }
        if (typeof node['subpath'] === 'string' && !node['subpath'].startsWith('#')) {
            findings.push(`${where}: the subpath does not start with #`)
        }
        if (
            node['backgroundStyle'] !== undefined &&
            !BACKGROUND_STYLES.includes(node['backgroundStyle'] as string)
        ) {
            findings.push(`${where}: the background style is not a style`)
        }
        if (strict) {
            const allowed = [...EVERY_NODE, ...(NODE_KEYS[type] ?? [])]
            for (const key of Object.keys(node)) {
                if (!allowed.includes(key))
                    findings.push(`${where}: the key ${key} is not of a ${type} node`)
            }
        }
    }
    const edgeIds = new Set<string>()
    for (const [index, edge] of (edges as unknown[]).entries()) {
        const where = `edge ${String(index)}`
        if (!isRecord(edge)) {
            findings.push(`${where} is not an object`)
            continue
        }
        if (typeof edge['id'] !== 'string' || edge['id'] === '') findings.push(`${where}: no id`)
        else if (edgeIds.has(edge['id']))
            findings.push(`${where}: the id ${edge['id']} is not unique`)
        else edgeIds.add(edge['id'])
        for (const key of ['fromNode', 'toNode']) {
            if (typeof edge[key] !== 'string' || !ids.has(edge[key])) {
                findings.push(`${where}: ${key} is no node of the canvas`)
            }
        }
        for (const key of ['fromSide', 'toSide']) {
            if (edge[key] !== undefined && !SIDES.includes(edge[key] as string)) {
                findings.push(`${where}: ${key} is not a side`)
            }
        }
        for (const key of ['fromEnd', 'toEnd']) {
            if (edge[key] !== undefined && !ENDS.includes(edge[key] as string)) {
                findings.push(`${where}: ${key} is not an end`)
            }
        }
        if (
            edge['color'] !== undefined &&
            (typeof edge['color'] !== 'string' || !COLOR.test(edge['color']))
        ) {
            findings.push(`${where}: the color is not a color`)
        }
        if (edge['label'] !== undefined && typeof edge['label'] !== 'string') {
            findings.push(`${where}: the label is not a text`)
        }
        if (strict) {
            for (const key of Object.keys(edge)) {
                if (!EDGE_KEYS.includes(key))
                    findings.push(`${where}: the key ${key} is not of an edge`)
            }
        }
    }
    return findings
}
