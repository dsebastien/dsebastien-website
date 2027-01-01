import Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'node:fs'
import { ANSWER_SCHEMA } from './request.ts'

// The batch service behind a small port, so that the tests use a fake one and
// the real one is a thin adapter of the official SDK.

/** The name of the key. Only this name is read, so the key of another program is never used. */
export const KEY_NAME = 'NOTES_TRANSLATION_API_KEY'

/** What one request asks. */
export interface ServiceRequest {
    readonly customId: string
    readonly model: string
    readonly effort: 'low' | 'medium' | 'high'
    readonly system: string
    readonly message: string
    readonly mostTokens: number
}

/** The tokens that the service counted for an answer. */
export interface Usage {
    readonly input: number
    readonly cacheWrite: number
    readonly cacheRead: number
    /** With the tokens of the thinking in it. */
    readonly output: number
    readonly thinking: number
}

export type ServiceResult = { readonly customId: string } & (
    | {
          readonly type: 'succeeded'
          readonly stopReason: string
          readonly text: string
          readonly usage: Usage
      }
    /** `again`: the same request can work. Without it, the request itself is wrong. */
    | { readonly type: 'failed'; readonly reason: string; readonly again: boolean }
)

export interface BatchState {
    readonly id: string
    readonly createdAt: string
    readonly ended: boolean
    readonly requests: number
}

export interface TranslationService {
    countTokens(request: ServiceRequest): Promise<number>
    create(requests: readonly ServiceRequest[]): Promise<BatchState>
    retrieve(id: string): Promise<BatchState>
    /** The newest batches first. */
    list(): Promise<readonly BatchState[]>
    results(id: string): AsyncIterable<ServiceResult>
}

/**
 * The value of one variable of a `.env` file. No other line is kept, and
 * nothing of the file goes into an error.
 */
export function readKey(envFile: string | undefined, name = KEY_NAME): string {
    const fromProcess = process.env[name]
    if (fromProcess !== undefined && fromProcess !== '') return fromProcess
    if (envFile !== undefined) {
        const line = readFileSync(envFile, 'utf8')
            .split(/\r?\n/u)
            .find((text) => text.startsWith(`${name}=`))
        const value = line
            ?.slice(name.length + 1)
            .trim()
            .replace(/^(["'])(.*)\1$/u, '$2')
        if (value !== undefined && value !== '') return value
    }
    throw new Error(`${name} is not set`)
}

/** The parameters of a message, the same for the count and for the batch. */
function parametersOf(request: ServiceRequest) {
    return {
        model: request.model,
        system: [
            {
                type: 'text' as const,
                text: request.system,
                // One hour: the requests of a batch run one after the other for longer than five minutes.
                cache_control: { type: 'ephemeral' as const, ttl: '1h' as const }
            }
        ],
        messages: [{ role: 'user' as const, content: request.message }],
        output_config: {
            effort: request.effort,
            format: { type: 'json_schema' as const, schema: ANSWER_SCHEMA }
        }
    }
}

/** The service over the network. */
export function networkService(apiKey: string, baseURL?: string): TranslationService {
    const client = new Anthropic({ apiKey, ...(baseURL === undefined ? {} : { baseURL }) })
    const stateOf = (batch: Anthropic.Messages.MessageBatch): BatchState => {
        const counts = batch.request_counts
        return {
            id: batch.id,
            createdAt: batch.created_at,
            ended: batch.processing_status === 'ended',
            requests:
                counts.processing +
                counts.succeeded +
                counts.errored +
                counts.canceled +
                counts.expired
        }
    }
    return {
        countTokens: async (request) =>
            (await client.messages.countTokens(parametersOf(request))).input_tokens,
        create: async (requests) =>
            stateOf(
                await client.messages.batches.create({
                    requests: requests.map((request) => ({
                        custom_id: request.customId,
                        params: { ...parametersOf(request), max_tokens: request.mostTokens }
                    }))
                })
            ),
        retrieve: async (id) => stateOf(await client.messages.batches.retrieve(id)),
        list: async () => (await client.messages.batches.list({ limit: 50 })).data.map(stateOf),
        results: async function* (id) {
            for await (const {
                custom_id: customId,
                result
            } of await client.messages.batches.results(id)) {
                if (result.type === 'succeeded') {
                    const { message } = result
                    const { usage } = message
                    yield {
                        customId,
                        type: 'succeeded',
                        stopReason: message.stop_reason ?? '',
                        text: message.content
                            .map((block) => (block.type === 'text' ? block.text : ''))
                            .join(''),
                        usage: {
                            input: usage.input_tokens,
                            cacheWrite: usage.cache_creation_input_tokens ?? 0,
                            cacheRead: usage.cache_read_input_tokens ?? 0,
                            output: usage.output_tokens,
                            thinking: usage.output_tokens_details?.thinking_tokens ?? 0
                        }
                    }
                } else if (result.type === 'errored') {
                    const { type } = result.error.error
                    yield {
                        customId,
                        type: 'failed',
                        reason: type,
                        again: type !== 'invalid_request_error'
                    }
                } else yield { customId, type: 'failed', reason: result.type, again: true }
            }
        }
    }
}
