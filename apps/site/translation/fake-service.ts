import type { BatchState, ServiceRequest, ServiceResult, TranslationService } from './service.ts'

// A service for the tests, in memory: it translates with a table, and it can
// fail in each way in which the real one can.

/** What a request does in place of a good answer. */
export type Trouble =
    | 'expired'
    | 'errored'
    | 'overloaded'
    | 'refusal'
    | 'max_tokens'
    | 'schema_enforcement_failed'
    | 'broken'

export class FakeService implements TranslationService {
    /** Every request that came, in its order. */
    readonly requests: ServiceRequest[] = []
    readonly #batches: { state: BatchState; requests: readonly ServiceRequest[] }[] = []
    readonly #words: ReadonlyMap<string, string>
    /** The trouble of the next requests, one each. */
    troubles: (Trouble | undefined)[] = []
    /** True: the service takes the next batch, and its answer never comes back. */
    losesAnswer = false
    isOpen = true
    now = new Date('2031-03-14T07:30:00Z')

    constructor(words: Readonly<Record<string, string>>) {
        this.#words = new Map(Object.entries(words))
    }

    countTokens(request: ServiceRequest): Promise<number> {
        return Promise.resolve(Math.ceil((request.system.length + request.message.length) / 3))
    }

    create(requests: readonly ServiceRequest[]): Promise<BatchState> {
        const state = {
            id: `batch-${String(this.#batches.length + 1)}`,
            createdAt: this.now.toISOString(),
            ended: false,
            requests: requests.length
        }
        this.#batches.push({ state, requests })
        this.requests.push(...requests)
        return this.losesAnswer
            ? Promise.reject(new Error('the connection closed'))
            : Promise.resolve(state)
    }

    retrieve(id: string): Promise<BatchState> {
        const batch = this.#batches.find(({ state }) => state.id === id)
        if (batch === undefined) return Promise.reject(new Error('no such batch'))
        return Promise.resolve({ ...batch.state, ended: !this.isOpen })
    }

    list(): Promise<readonly BatchState[]> {
        return Promise.resolve(this.#batches.map(({ state }) => state).reverse())
    }

    async *results(id: string): AsyncIterable<ServiceResult> {
        const batch = this.#batches.find(({ state }) => state.id === id)
        // The results come in any order.
        for (const request of [...(batch?.requests ?? [])].reverse()) {
            await Promise.resolve()
            yield this.#result(request, this.troubles.shift())
        }
    }

    #result(request: ServiceRequest, trouble: Trouble | undefined): ServiceResult {
        const { customId } = request
        if (trouble === 'expired') return { customId, type: 'failed', reason: trouble, again: true }
        if (trouble === 'errored') {
            return { customId, type: 'failed', reason: 'invalid_request_error', again: false }
        }
        if (trouble === 'overloaded') {
            return { customId, type: 'failed', reason: 'overloaded_error', again: true }
        }
        const parts = [...request.message.matchAll(/^\[(\d+) \w+\] (.*)$/gmu)].map(
            ([, number = '', text = '']) => `${number}|${this.#words.get(text) ?? text}`
        )
        const answer = JSON.stringify({ parts })
        return {
            customId,
            type: 'succeeded',
            stopReason: trouble === undefined || trouble === 'broken' ? 'end_turn' : trouble,
            text: trouble === undefined ? answer : answer.slice(0, answer.length / 2),
            usage: { input: 1000, cacheWrite: 0, cacheRead: 2000, output: 500, thinking: 100 }
        }
    }
}
