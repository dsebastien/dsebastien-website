import type { RateLimiter } from '../agent-search.ts'
import type { CapNamespace } from '../daily-cap.ts'
import { callCap } from './call-cap.ts'
import { createMcpServer } from './server.ts'
import type { SiteBinding } from './site.ts'

// The Worker of the MCP server of the site (issue 23, MCP-03): a Worker of its
// own, so that a fault in it never reaches the pages. It has the service
// binding to the Worker of the site, the rate limit and the daily cap, and
// nothing else: no secret, no storage of the site, nothing that it can write.

// The class of the Durable Object of the daily cap: the host finds it in the exports.
export { McpCallCap } from './call-cap.ts'

/** The bindings of the Worker (`mcpConfiguration()`). */
export interface McpEnvironment {
    readonly SITE: SiteBinding
    readonly CLIENT_LIMITER: RateLimiter
    readonly CALL_CAP: CapNamespace
}

let server: ReturnType<typeof createMcpServer> | undefined

export default {
    fetch(request: Request, env: McpEnvironment): Promise<Response> {
        server ??= createMcpServer({
            site: env.SITE,
            limiter: env.CLIENT_LIMITER,
            cap: callCap(env.CALL_CAP, Date.now),
            report: (kind) => {
                console.error(`mcp: ${kind}`)
            }
        })
        return server(request)
    }
}
