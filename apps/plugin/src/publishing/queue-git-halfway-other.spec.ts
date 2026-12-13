import { describeHalfwayScenarios } from './queue-test-setup.ts'

// The scenarios of the publication queue (issue 33) that stop halfway and are not
// a publication that runs again, on real git (`makeTestStores()`, issue 247): a
// takedown or an unpublish, a pull, a commit of another device. The scenarios of a
// publication that stops halfway are in `queue-git-halfway-publication.spec.ts`;
// the set-up is in `queue-test-setup.ts`.

describeHalfwayScenarios(false)
