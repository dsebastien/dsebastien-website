import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import {
    answer,
    LARGEST_MESSAGE,
    MCP_TOOLS,
    outcomeOfEdit,
    outcomeOfGuards,
    outcomeOfPublication,
    outcomeOfTakedown,
    PROTOCOL_VERSIONS,
    tooLargeAnswer,
    toolCallOf,
    TOOL_NAMES
} from './mcp.ts'
import type { ToolCall, ToolOutcome } from './mcp.ts'
import definitions from './mcp-tools.json'
import { lockMessage } from './tool.ts'

// The protocol of the MCP server of the publishing tool (issue 41, TOOL-03):
// the shared cases that the Rust face reads too (`cli/src/mcp.rs`). The
// operations are a stand-in here: the cases check the messages, the
// arguments and the answers. The operations on a real device are tested in
// `mcp-server.spec.ts`.
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/mcp.json', import.meta.url))

interface Case {
    readonly name: string
    readonly request: unknown
    readonly call: unknown
    readonly operation?: { output?: string; failure?: string; deploy?: string; error?: string }
    readonly response: unknown
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
interface FailureCase {
    readonly name: string
    readonly kind: 'publication' | 'takedown'
    readonly items: { path: string; reason?: string; message?: string }[]
    readonly failure: string | null
}

const shared = (await Bun.file(CASES).json()) as {
    cases: Case[]
    largestMessage: { bytes: number; lineEnds: string[]; response: unknown }
    lockError: { lock: string; message: string }
    failures: { cases: FailureCase[] }
}
const cases = shared.cases

const INFO = { name: 'dsebastien-vault-publish', version: 'test' }

/** The expected answer, with the instructions and the tools of `mcp-tools.json`. */
function expected(value: unknown): unknown {
    if (value === '<instructions>') {
        return definitions.instructions
    }
    if (value === '<tools>') {
        return definitions.tools
    }
    if (Array.isArray(value)) {
        return value.map(expected)
    }
    if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expected(item)]))
    }
    return value
}

describe('the shared cases of the MCP server', () => {
    test.each(cases.map((one) => [one.name, one] as const))('%s', async (_name, one) => {
        const calls: ToolCall[] = []
        const operations = (call: ToolCall): Promise<ToolOutcome> => {
            calls.push(call)
            const outcome = one.operation ?? {}
            if (outcome.error !== undefined) {
                return Promise.reject(new Error(outcome.error))
            }
            return Promise.resolve({
                output: outcome.output ?? '',
                ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
                ...(outcome.deploy === undefined ? {} : { deploy: outcome.deploy })
            })
        }
        const message = typeof one.request === 'string' ? one.request : JSON.stringify(one.request)

        const response = await answer(message, INFO, operations)

        expect(calls).toEqual(one.call === null ? [] : [one.call as ToolCall])
        expect(response === undefined ? null : JSON.parse(response)).toEqual(expected(one.response))
    })

    test('the shared file has cases of each kind', () => {
        expect(cases.length).toBeGreaterThan(30)
        const called = new Set(
            cases.flatMap((one) => (one.call === null ? [] : [(one.call as ToolCall).tool]))
        )
        expect([...called].sort()).toEqual([...TOOL_NAMES].sort())
    })
})

describe('the notes that a publication left out for the index of Obsidian (issue 264)', () => {
    test('come as data after the failure, and the shared answers have none', async () => {
        const request = JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'publish', arguments: { plan: '0123456789abcdef' } }
        })
        const response = await answer(request, INFO, () =>
            Promise.resolve({
                output: '{}',
                failure: '1 note of the plan was left out: "A.md": text',
                notPublished: [{ path: 'A.md', text: 'text' }]
            })
        )

        const result = JSON.parse(response ?? '{}') as {
            result: { isError: boolean; content: { text: string }[] }
        }
        expect(result.result.isError).toBe(true)
        const texts = result.result.content.map((one) => one.text)
        expect(texts.slice(0, 2)).toEqual(['{}', '1 note of the plan was left out: "A.md": text'])
        expect(JSON.parse(texts[2] ?? '')).toEqual({
            notPublished: [{ path: 'A.md', reason: 'text' }]
        })
        expect(texts).toHaveLength(3)
    })
})

describe('the error of a run that meets the lock (issue 107)', () => {
    test('says that unlock comes only after a restart, as the Rust face', () => {
        expect(lockMessage(shared.lockError.lock)).toBe(shared.lockError.message)
    })
})

describe('the largest message (issue 107)', () => {
    test('is the size of the shared file, with its answer', () => {
        expect(LARGEST_MESSAGE).toBe(shared.largestMessage.bytes)
        expect(JSON.parse(tooLargeAnswer())).toEqual(shared.largestMessage.response)
    })
})

describe('the tools of the MCP server', () => {
    test('are the tools of the shared file, in its order', () => {
        expect(MCP_TOOLS).toEqual(definitions.tools)
        expect(definitions.tools.map((tool): string => tool.name)).toEqual([...TOOL_NAMES])
    })

    test('are the operations of the command line program (TOOL-03, TEST-17)', () => {
        // The Rust face compares its tools with its commands (`cli/src/mcp.rs`).
        expect([...TOOL_NAMES].sort()).toEqual([
            'allow',
            'confirm_store_state',
            'deny',
            'deploy',
            'guards',
            'ignore',
            'index',
            'noindex',
            'pattern',
            'plan',
            'publish',
            'raise',
            'status',
            'takedown',
            'topic',
            'type',
            'unignore',
            'unlock',
            'unpattern',
            'unpublish',
            'untopic',
            'untype'
        ])
    })

    test.each(TOOL_NAMES.map((name) => [name]))('%s has a call', (name) => {
        const args =
            name === 'publish'
                ? { plan: '0123456789abcdef' }
                : name === 'unpublish' || name === 'takedown'
                  ? { paths: ['a.md'] }
                  : [
                          'deny',
                          'allow',
                          'ignore',
                          'unignore',
                          'noindex',
                          'index',
                          'topic',
                          'untopic',
                          'raise',
                          'pattern',
                          'unpattern',
                          'type',
                          'untype'
                      ].includes(name)
                    ? { path: 'a.md' }
                    : name === 'confirm_store_state'
                      ? { head: '1'.repeat(40) }
                      : {}
        expect(toolCallOf(name, args).tool).toBe(name)
    })

    test('the selection of a plan holds every list of the selection file', () => {
        // The lists of `plan --selection` (cli/src/main.rs).
        const plan = definitions.tools.find((tool) => tool.name === 'plan')
        expect(Object.keys(plan?.inputSchema.properties ?? {}).sort()).toEqual([
            'accept',
            'hold',
            'include',
            'pair',
            'remove'
        ])
    })

    test('the newest version comes first', () => {
        expect([...PROTOCOL_VERSIONS].sort().reverse()).toEqual([...PROTOCOL_VERSIONS])
    })
})

const SKILL = fileURLToPath(
    new URL('../../../../skills/developassion-publish-notes/SKILL.md', import.meta.url)
)
const text = await Bun.file(SKILL).text()

describe('the skill of the publishing tool (TOOL-04)', () => {
    test('names every tool, and every argument of each tool', () => {
        for (const tool of definitions.tools) {
            expect(text).toContain(`\`${tool.name}\``)
            for (const key of Object.keys(tool.inputSchema.properties)) {
                expect(text).toContain(`\`${key}\``)
            }
        }
    })

    test('names the faces: the server of the plugin, the mcp command and the commands', () => {
        expect(text).toContain('http://127.0.0.1:<port>/mcp')
        expect(text).toContain('dsebastien-vault-publish mcp --vault')
        expect(text).toContain('dsebastien-vault-publish status --vault')
    })

    test('has the name of its folder', () => {
        expect(text).toStartWith('---\nname: developassion-publish-notes\n')
    })

    test('the skill, the instructions of the tools and the tool give one list of exceptions to a stop (issue 107)', async () => {
        // Each exception is keyed on the first words of the message of the
        // tool, as both faces write it.
        const exceptions = [
            'is stale',
            'a publication stopped halfway on this device',
            'a publication runs on this device, or one stopped halfway'
        ]
        const sources = await Promise.all(
            ['./tool.ts', '../../../../cli/src/tool.rs'].map((file) =>
                Bun.file(fileURLToPath(new URL(file, import.meta.url))).text()
            )
        )
        for (const exception of exceptions) {
            expect(text).toContain(exception)
            expect(definitions.instructions).toContain(exception)
            for (const source of sources) {
                expect(source).toContain(exception)
            }
        }
        expect(text).toContain('three exceptions')
        expect(definitions.instructions).toContain('but in three cases')
        expect(text).not.toContain('the one exception')
        // The wait for a lock has a limit, and a lock that stays is the case for unlock.
        expect(text).toContain('three times at most')
        expect(definitions.instructions).toContain('three times at most')
        const unlock = definitions.tools.find((tool) => tool.name === 'unlock')
        expect(unlock?.description).toContain('restarted after the time of the lock')
    })
})

describe('the failure texts of the tools, shared with the Rust face (issue 107)', () => {
    const report = {
        attachmentsDeleted: [],
        attachmentsRemoved: [],
        attachmentsUploaded: [],
        failed: [],
        forcedRemoved: [],
        moved: [],
        originalsNotVerified: [],
        propertyRemoved: [],
        propertySet: [],
        published: [],
        removed: [],
        skipped: [],
        updated: [],
        warnings: []
    }

    test.each(shared.failures.cases.map((one) => [one.name, one] as const))('%s', (_name, one) => {
        const failure =
            one.kind === 'publication'
                ? outcomeOfPublication({
                      ...report,
                      failed: one.items.map((item) => ({
                          path: item.path,
                          reason: item.reason ?? ''
                      }))
                  }).failure
                : outcomeOfTakedown({
                      attachmentsDeleted: [],
                      propertyRemoved: [],
                      storageWarnings: one.items.map((item) => ({
                          path: item.path,
                          message: item.message ?? ''
                      })),
                      takenDown: ['a.md'],
                      warnings: []
                  }).failure

        expect(failure ?? null).toBe(one.failure)
    })

    test('the shared file has cases of both kinds', () => {
        expect(new Set(shared.failures.cases.map((one) => one.kind))).toEqual(
            new Set(['publication', 'takedown'])
        )
    })
})

describe('the output of the tools of the guards (issue 42)', () => {
    const event = {
        action: 'deny',
        device: 'garden-shed',
        face: 'mcp-server',
        id: '34f508006aa66095',
        path: 'Private',
        state: 'applied',
        time: '2031-06-01T09:00:00Z'
    } as const

    test('guards gives the deny list, the edits and the proposals, as the command writes them', () => {
        expect(
            outcomeOfGuards({
                denyList: ['Private'],
                edits: [event],
                excludedNoteTypes: ['movies'],
                homeTopics: ['garden/compost'],
                ignoredPaths: ['Boards/Shed.canvas'],
                namePatterns: ['Draft *'],
                noindexFolders: ['Archive'],
                proposals: []
            })
        ).toEqual({
            output: `{\n  "denyList": [\n    "Private"\n  ],\n  "edits": [\n    {\n      "action": "deny",\n      "device": "garden-shed",\n      "face": "mcp-server",\n      "id": "34f508006aa66095",\n      "path": "Private",\n      "state": "applied",\n      "time": "2031-06-01T09:00:00Z"\n    }\n  ],\n  "excludedNoteTypes": [\n    "movies"\n  ],\n  "homeTopics": [\n    "garden/compost"\n  ],\n  "ignoredPaths": [\n    "Boards/Shed.canvas"\n  ],\n  "namePatterns": [\n    "Draft *"\n  ],\n  "noindexFolders": [\n    "Archive"\n  ],\n  "proposals": []\n}\n`
        })
    })

    test('an edit gives its event under the key edit', () => {
        expect(JSON.parse(outcomeOfEdit(event).output)).toEqual({ edit: event })
        expect(outcomeOfEdit(event).failure).toBeUndefined()
    })
})
