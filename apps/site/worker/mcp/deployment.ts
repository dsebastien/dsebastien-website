import { rateLimitNamespace, type DeployTarget } from '../deployment.ts'
import { CLIENT_RATE, CPU_MS } from './limits.ts'
import { MCP_PATH } from './server.ts'

// The configuration of the Worker of the MCP server (issue 23, MCP-03). It
// comes from the target file of the site, so the server always goes to the host
// of the site that it reads. `scripts/deploy-mcp.ts` writes it.

/** The configuration of the Worker, as wrangler takes it. */
export interface McpConfiguration {
    readonly name: string
    readonly account_id: string
    readonly main: string
    readonly compatibility_date: string
    readonly workers_dev: false
    readonly preview_urls: false
    /** One path of the host of the site: the more specific route wins over the one of the site. */
    readonly routes: readonly [{ readonly pattern: string; readonly zone_name: string }]
    /** The Worker of the site: the only thing that the server reads. */
    readonly services: readonly [{ readonly binding: 'SITE'; readonly service: string }]
    readonly ratelimits: readonly [
        {
            readonly name: 'CLIENT_LIMITER'
            readonly namespace_id: string
            readonly simple: { readonly limit: number; readonly period: 10 | 60 }
        }
    ]
    readonly durable_objects: {
        readonly bindings: readonly [
            { readonly name: 'CALL_CAP'; readonly class_name: 'McpCallCap' }
        ]
    }
    readonly migrations: readonly [
        { readonly tag: string; readonly new_sqlite_classes: readonly ['McpCallCap'] }
    ]
    /** The count of the use of the server (`usage.ts`). The host makes the dataset at its first data point. */
    readonly analytics_engine_datasets: readonly [
        { readonly binding: 'USAGE'; readonly dataset: string }
    ]
    readonly limits: { readonly cpu_ms: number }
    /** No log of the invocations: the host would write the address of each client in it. */
    readonly observability: {
        readonly enabled: true
        readonly logs: { readonly enabled: true; readonly invocation_logs: false }
    }
}

/** The name of the Worker of the MCP server of a target. */
export function mcpWorkerName(target: DeployTarget): string {
    return `${target.worker}-mcp`
}

/**
 * The dataset of the count of the use of a Worker. Its name is the table of a
 * query, so it is a plain name of SQL: a letter first, then letters, digits
 * and `_` only.
 */
function usageDataset(worker: string): string {
    return `calls_${worker.replaceAll(/[^a-z0-9]/gu, '_')}`
}

/**
 * The configuration of the MCP server of a target. A target that readers and
 * search engines see (`noindex: false`) is refused unless the caller says
 * `production`: the server goes public only on the word of the author.
 *
 * @param main the entry of the Worker (`worker.ts` of this folder)
 */
export function mcpConfiguration(
    target: DeployTarget,
    main: string,
    options: { readonly production: boolean }
): McpConfiguration {
    if (!target.noindex && !options.production) {
        throw new Error('the target is not a preview: --production is required for it')
    }
    const name = mcpWorkerName(target)
    return {
        name,
        account_id: target.accountId,
        main,
        compatibility_date: '2026-11-01',
        workers_dev: false,
        preview_urls: false,
        routes: [{ pattern: `${target.host}${MCP_PATH}`, zone_name: target.zone }],
        services: [{ binding: 'SITE', service: target.worker }],
        ratelimits: [
            {
                name: 'CLIENT_LIMITER',
                namespace_id: rateLimitNamespace(name),
                simple: CLIENT_RATE
            }
        ],
        durable_objects: { bindings: [{ name: 'CALL_CAP', class_name: 'McpCallCap' }] },
        migrations: [{ tag: 'mcp-call-cap-1', new_sqlite_classes: ['McpCallCap'] }],
        analytics_engine_datasets: [{ binding: 'USAGE', dataset: usageDataset(name) }],
        limits: { cpu_ms: CPU_MS },
        observability: { enabled: true, logs: { enabled: true, invocation_logs: false } }
    }
}
