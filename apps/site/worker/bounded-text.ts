/** The start of a body as text, and whether it holds more. */
export interface TextStart {
    readonly text: string
    /** True when the body has more bytes than the limit: the rest is not read. */
    readonly cut: boolean
}

/** Reads a body as UTF-8 up to a number of bytes, and cancels the rest. */
export async function textStart(
    body: ReadableStream<Uint8Array> | null,
    limit: number
): Promise<TextStart> {
    if (body === null) {
        return { text: '', cut: false }
    }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let left = limit
    for (;;) {
        const { done, value } = await reader.read()
        if (done) {
            return { text: text + decoder.decode(), cut: false }
        }
        if (value.byteLength > left) {
            // A sign that the limit cuts in two is left out.
            text += decoder.decode(value.subarray(0, left), { stream: true })
            await reader.cancel().catch(() => undefined)
            return { text, cut: true }
        }
        left -= value.byteLength
        text += decoder.decode(value, { stream: true })
    }
}

/** The body of a request as text, or `undefined` when it has more bytes than the limit. */
export async function boundedText(request: Request, limit: number): Promise<string | undefined> {
    if (Number(request.headers.get('content-length') ?? '0') > limit) {
        return undefined
    }
    const { text, cut } = await textStart(request.body, limit)
    return cut ? undefined : text
}
