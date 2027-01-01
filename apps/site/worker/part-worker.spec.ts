import { describe, expect, test } from 'bun:test'
import { createPartWorker } from './part-worker.ts'

/** A Worker of the site that answers with what it was asked. */
function echo(headers: Record<string, string> = {}): Parameters<typeof createPartWorker>[0] {
    return {
        fetch: async (request, env) => {
            const file = await env.ASSETS.fetch(new Request('https://static.invalid/-/a.json'))
            return new Response(`${request.url} ${await file.text()}`, { headers })
        }
    }
}
const env = { ASSETS: { fetch: (request: Request) => Promise.resolve(new Response(request.url)) } }

describe('the Worker of a part', () => {
    test('asks the site without the prefix, and its files with it', async () => {
        const answer = await createPartWorker(echo()).fetch(
            new Request('https://garden.example.com/fr/Water+Plan?a=1'),
            env
        )
        expect(await answer.text()).toBe(
            'https://garden.example.com/Water+Plan?a=1 https://static.invalid/fr/-/a.json'
        )
    })

    test('puts the prefix into the addresses of the headers, but not into the shared ones', async () => {
        const answer = await createPartWorker(
            echo({
                location: '/Water+Plan',
                link: '</-/md/Soil.md>; rel="alternate", <https://notes.dsebastien.net/Soil>; rel="canonical", </.well-known/ai-catalog.json>; rel="ai-catalog"'
            })
        ).fetch(new Request('https://garden.example.com/fr/x'), env)
        expect(answer.headers.get('location')).toBe('/fr/Water+Plan')
        expect(answer.headers.get('link')).toBe(
            '</fr/-/md/Soil.md>; rel="alternate", <https://notes.dsebastien.net/fr/Soil>; rel="canonical", </.well-known/ai-catalog.json>; rel="ai-catalog"'
        )
    })

    test('sends the bare prefix to the home page of the part', async () => {
        const answer = await createPartWorker(echo()).fetch(
            new Request('https://garden.example.com/fr?q=1'),
            env
        )
        expect(answer.status).toBe(301)
        expect(answer.headers.get('location')).toBe('/fr/?q=1')
    })
})
