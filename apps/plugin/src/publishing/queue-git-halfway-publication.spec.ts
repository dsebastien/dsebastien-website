import { describeHalfwayScenarios } from './queue-test-setup.ts'

// The scenarios of the publication queue (issue 33) in which a publication stops
// halfway, on real git (`makeTestStores()`, issue 247): its recovery when it runs
// again. The scenarios in which another run stops, or that recover with a pull or
// a commit of another device, are in `queue-git-halfway-other.spec.ts`; the set-up
// is in `queue-test-setup.ts`.

describeHalfwayScenarios(true)
