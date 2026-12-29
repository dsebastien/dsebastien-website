import { describe, expect, test } from 'bun:test'
import { workerConfiguration, type DeployTarget } from '../deployment.ts'
import { mcpConfiguration } from './deployment.ts'
import { CLIENT_RATE } from './limits.ts'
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
        expect(limit.simple).toEqual(CLIENT_RATE)
        const site = workerConfiguration(TARGET, { main: 'worker.ts', dist: 'dist' })
        expect(limit.namespace_id).not.toBe(site.ratelimits[0].namespace_id)
    })

    test('names only what the entry of the Worker exports', () => {
        const [binding] = configuration.durable_objects.bindings
        expect(Object.keys(entry)).toContain(binding.class_name)
        expect(configuration.migrations[0].new_sqlite_classes).toEqual([binding.class_name])
    })

    test('is refused for a public host unless the caller says production', () => {
        expect(() => mcpConfiguration(PUBLIC, 'worker.ts', { production: false })).toThrow(
            '--production is required'
        )
        expect(mcpConfiguration(PUBLIC, 'worker.ts', { production: true }).name).toBe('garden-mcp')
    })
})
