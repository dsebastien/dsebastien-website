import { describe, expect, test } from 'bun:test'
import { boundedText, textStart } from './bounded-text.ts'

/** A body of chunks that says how many of them were read. */
function body(chunks: readonly Uint8Array[]) {
    const state = { read: 0, cancelled: false }
    const stream = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                const chunk = chunks[state.read]
                if (chunk === undefined) {
                    controller.close()
                    return
                }
                state.read += 1
                controller.enqueue(chunk)
            },
            cancel() {
                state.cancelled = true
            }
        },
        { highWaterMark: 0 }
    )
    return { stream, state }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('the start of a body', () => {
    test('is the whole text of a body at the limit', async () => {
        expect(await textStart(body([bytes('ab'), bytes('cd')]).stream, 4)).toEqual({
            text: 'abcd',
            cut: false
        })
        expect(await textStart(null, 4)).toEqual({ text: '', cut: false })
    })

    test('stops the read over the limit, and never cuts a sign in two', async () => {
        const { stream, state } = body([bytes('ab'), bytes('é€'), bytes('z'), bytes('z')])
        // The limit falls inside the bytes of the second sign of the second chunk.
        expect(await textStart(stream, 5)).toEqual({ text: 'abé', cut: true })
        expect(state).toEqual({ read: 2, cancelled: true })
    })
})

describe('the bounded text of a request', () => {
    const request = (text: string, headers: Record<string, string> = {}): Request =>
        new Request('https://garden.example/', { method: 'POST', body: text, headers })

    test('is nothing over the limit, by the length of its header or by its bytes', async () => {
        expect(await boundedText(request('seed'), 4)).toBe('seed')
        expect(await boundedText(request('seeds'), 4)).toBeUndefined()
        expect(await boundedText(request('s', { 'content-length': '5' }), 4)).toBeUndefined()
        // A header that says too little does not help.
        expect(await boundedText(request('seeds', { 'content-length': '1' }), 4)).toBeUndefined()
    })
})
