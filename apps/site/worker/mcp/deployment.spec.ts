import { describe, expect, test } from 'bun:test'
import { workerConfiguration, type DeployTarget } from '../deployment.ts'
import { mcpConfiguration } from './deployment.ts'
import * as entry from './worker.ts'

// The Worker of the MCP server (issue 23): its configuration and its entry,
// for an invented target.

const TARGET: DeployTarget = {
    accountId: '0123456789abcdef0123456789abcdef',
    worker: 'garden',
    bucket: 'garden-files',
    host: 'preview.garden.example',
    zone: 'garden.example',
    noindex: true
}
const PUBLIC = { ...TARGET, noindex: false }

describe('the configuration of the MCP server', () => {
    const configuration = mcpConfiguration(TARGET, 'worker.ts', { production: false })

    test('is a Worker of its own on one path of the host of the site', () => {
        expect(configuration).toMatchObject({
            name: 'garden-mcp',
            account_id: TARGET.accountId,
            workers_dev: false,
            preview_urls: false,
            routes: [{ pattern: 'preview.garden.example/-/mcp', zone_name: 'garden.example' }],
            services: [{ binding: 'SITE', service: 'garden' }],
            limits: { cpu_ms: 300 }
        })
    })

    test('has no storage of the site and no variable, and no log of the client addresses', () => {
        expect(Object.keys(configuration)).not.toContain('r2_buckets')
        expect(Object.keys(configuration)).not.toContain('vars')
        expect(Object.keys(configuration)).not.toContain('assets')
        expect(configuration.observability.logs.invocation_logs).toBe(false)
    })

    test('has a rate limit that it shares with no other Worker', () => {
        const [limit] = configuration.ratelimits
        expect(limit.simple).toEqual({ limit: 60, period: 60 })
        const site = workerConfiguration(TARGET, { main: 'worker.ts', dist: 'dist' })
        expect(limit.namespace_id).not.toBe(site.ratelimits[0].namespace_id)
    })

    test('names only what the entry of the Worker exports', () => {
        const [binding] = configuration.durable_objects.bindings
        expect(Object.keys(entry)).toContain(binding.class_name)
        expect(configuration.migrations[0].new_sqlite_classes).toEqual([binding.class_name])
    })

    test('writes the use of the server in a dataset of its own, with a name that SQL takes', () => {
        expect(configuration.analytics_engine_datasets).toEqual([
            { binding: 'USAGE', dataset: 'calls_garden_mcp' }
        ])
        const other = { ...TARGET, worker: '9-lives' }
        const [{ dataset }] = mcpConfiguration(other, 'worker.ts', {
            production: false
        }).analytics_engine_datasets
        expect(dataset).toBe('calls_9_lives_mcp')
    })

    test('gives the entry each binding under the name that it reads', async () => {
        const points: unknown[] = []
        const environment = {
            [configuration.services[0].binding]: {
                fetch: () => Promise.resolve(new Response(null, { status: 404 }))
            },
            [configuration.ratelimits[0].name]: { limit: () => Promise.resolve({ success: true }) },
            [configuration.durable_objects.bindings[0].name]: {
                idFromName: (name: string) => name,
                get: () => ({ fetch: () => Promise.resolve(new Response(null, { status: 204 })) })
            },
            [configuration.analytics_engine_datasets[0].binding]: {
                writeDataPoint: (point: unknown) => points.push(point)
            }
        } as unknown as entry.McpEnvironment
        const steps = [{ id: 'a', command: 'read_note', params: { paths: ['/Weed'] } }]
        const response = await entry.default.fetch(
            new Request('https://preview.garden.example/-/mcp', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'mcp-protocol-version': '2025-11-25',
                    'cf-connecting-ip': '192.0.2.7'
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'execute', arguments: { steps } }
                })
            }),
            environment
        )
        expect(await response.text()).toContain('No published note')
        expect(points).toHaveLength(1)
    })

    test('is refused for a public host unless the caller says production', () => {
        expect(() => mcpConfiguration(PUBLIC, 'worker.ts', { production: false })).toThrow(
            '--production is required'
        )
        expect(mcpConfiguration(PUBLIC, 'worker.ts', { production: true }).name).toBe('garden-mcp')
    })
})
