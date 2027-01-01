import { describe, expect, test } from 'bun:test'
import type { DeployTarget } from './deployment.ts'
import { partConfiguration, partEnvironment, partRefusal } from './part-deployment.ts'

const target: DeployTarget = {
    accountId: '0123456789abcdef0123456789abcdef',
    worker: 'garden',
    bucket: 'garden-files',
    host: 'garden.example.com',
    zone: 'example.com',
    noindex: true
}
const made = (): Record<string, unknown> => ({
    ...partConfiguration(target, { main: 'part-worker.ts', files: 'out' }, 8)
})

describe('the deployment of a part', () => {
    test('names the Worker and the routes of the part, and no storage', () => {
        const configuration = made()
        expect(configuration['name']).toBe('garden-fr')
        expect(configuration['routes']).toEqual([
            { pattern: 'garden.example.com/fr', zone_name: 'example.com' },
            { pattern: 'garden.example.com/fr/*', zone_name: 'example.com' }
        ])
        expect(Object.keys(configuration)).not.toContain('r2_buckets')
        expect(Object.keys(configuration)).not.toContain('durable_objects')
        expect(partRefusal(target, configuration)).toBeUndefined()
    })

    test('refuses a configuration that touches something else', () => {
        for (const change of [
            { name: 'garden' },
            { name: 'other' },
            { routes: [{ pattern: 'garden.example.com/*', zone_name: 'example.com' }] },
            { routes: [] },
            { env: { production: {} } },
            { route: 'garden.example.com/*' }
        ]) {
            expect(partRefusal(target, { ...made(), ...change })).toBeString()
        }
        expect(partRefusal(target, undefined)).toBeString()
    })

    test('refuses a host that is indexed', () => {
        expect(() =>
            partConfiguration({ ...target, noindex: false }, { main: 'a', files: 'b' }, 8)
        ).toThrow('preview')
    })

    test('takes the names of the connected Worker out of the environment', () => {
        expect(
            partEnvironment({
                WRANGLER_CI_OVERRIDE_NAME: 'garden',
                WRANGLER_CI_MATCH_TAG: 'tag',
                WRANGLER_OUTPUT_FILE_PATH: 'x',
                PATH: '/bin'
            })
        ).toEqual({ PATH: '/bin' })
    })
})
