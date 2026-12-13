import { describe, test } from 'bun:test'
import { makeTestStores } from '@dsebastien-website/testing'
import { runScenario, scenarios, stopsAPublication, stopsHalfway } from './queue-test-setup.ts'

// The scenarios of the publication queue (issue 33) that stop halfway and are not
// a publication that runs again, on real git (`makeTestStores()`, issue 247): a
// takedown or an unpublish, a pull, a commit of another device. The scenarios of a
// publication that stops halfway are in `queue-git-halfway-publication.spec.ts`;
// the set-up is in `queue-test-setup.ts`.

describe.each(
    scenarios
        .filter((scenario) => stopsHalfway(scenario) && !stopsAPublication(scenario))
        .map((scenario) => [scenario.name, scenario] as const)
)('scenario of the publication queue: %s', (_name, scenario) => {
    test('every step gives what the shared file states', async () => {
        await using stores = await makeTestStores()
        await runScenario(stores, scenario)
    }, 120_000)
})
