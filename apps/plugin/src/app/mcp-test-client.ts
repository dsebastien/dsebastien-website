import { request } from 'node:http'

// A client of the tests of the MCP server of the plugin, with no import of
// Bun: the tests run it under Bun, and a check by hand under Node, where a
// reset of the server shows (issue 107).

/**
 * Writes a body of 2 MiB in chunks of 64 KiB with no Content-Length, as a
 * client of Node does, and gives the status and the body of the answer. It
 * runs under Node too: the reset that a server can give
 * there shows only on Node.
 */
export function chunkedTooLarge(
    port: number,
    key: string
): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const outgoing = request(
            {
                host: '127.0.0.1',
                port,
                method: 'POST',
                path: '/mcp',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` }
            },
            (incoming) => {
                const chunks: Buffer[] = []
                incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
                incoming.on('end', () => {
                    resolve({
                        status: incoming.statusCode ?? 0,
                        body: Buffer.concat(chunks).toString('utf8')
                    })
                })
            }
        )
        outgoing.on('error', reject)
        const chunk = Buffer.alloc(64 * 1024, 0x20)
        let written = 0
        const next = (): void => {
            while (written < 2 * 1024 * 1024) {
                written += chunk.length
                if (!outgoing.write(chunk)) {
                    outgoing.once('drain', next)
                    return
                }
            }
            outgoing.end()
        }
        next()
    })
}
