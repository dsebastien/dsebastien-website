import { MCP_SERVER_CARD_PATH } from '@dsebastien-website/resolver'
import { CALLS_PER_CLIENT, CALLS_PER_DAY, CLIENT_RATE, STEPS } from '../worker/mcp/limits.ts'
import { MCP_PATH, SERVER, VERSIONS } from '../worker/mcp/server.ts'
import { count } from './generated-pages.ts'
import { AUTHOR, SITE_NAME } from './site.ts'

// The files by which an agent finds the MCP server of the site (issue 23,
// R211): the server card, the AI Catalog that names it, and the section of
// `/llms.txt`. The name, the version, the revisions of the protocol and the
// limits come from the code of the server, so no file says something else than
// it. Each address is on the origin of the host of the build
// (`hostOriginOfBuild()`): the files of a preview name the server of the preview.

const TITLE = `${SITE_NAME} MCP server`

/** At most 100 characters: the limit of the server card. */
const DESCRIPTION = `Notes and canvases of ${AUTHOR}: find by title, list by type or tag, and read. Read only.`

/** The media type of a server card (SEP-2127). */
const SERVER_CARD_TYPE = 'application/mcp-server-card+json'

/**
 * The server card (SEP-2127, the extension `io.modelcontextprotocol/server-card`):
 * who the server is and where it answers. The specification leaves out the
 * tools and the capabilities on purpose: a client asks the server for them. The
 * name must be `<host in reverse>/<name>`: the name is the one of the server.
 */
export function serverCard(origin: string) {
    const host = new URL(origin).hostname.split('.').reverse().join('.')
    return {
        $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
        name: `${host}/${SERVER.name}`,
        version: SERVER.version,
        title: TITLE,
        description: DESCRIPTION,
        websiteUrl: new URL('/', origin).href,
        remotes: [
            {
                type: 'streamable-http',
                url: new URL(MCP_PATH, origin).href,
                supportedProtocolVersions: VERSIONS
            }
        ]
    }
}

/**
 * The AI Catalog of the site, with the terms that the Agentic Resource
 * Discovery specification adds for a search (`representativeQueries`): one
 * entry, the MCP server, by its server card. The identifier has the form
 * `urn:air:<domain>:<name>:<kind>`.
 */
export function aiCatalog(origin: string) {
    const host = new URL(origin).hostname
    return {
        // The version of the AI Catalog specification that the file follows.
        specVersion: '0.9',
        host: { displayName: SITE_NAME, identifier: host },
        entries: [
            {
                identifier: `urn:air:${host}:${SERVER.name}:mcp`,
                displayName: TITLE,
                type: SERVER_CARD_TYPE,
                url: new URL(MCP_SERVER_CARD_PATH, origin).href,
                description: DESCRIPTION,
                representativeQueries: [
                    `find the notes of ${AUTHOR} with "knowledge management" in their title`,
                    'read the full text of the note with a given title',
                    'which notes link to a note, and which notes does it link to',
                    'list the book notes that changed last, or every note with a tag',
                    'show what is on a canvas and the notes that it connects'
                ]
            }
        ]
    }
}

/**
 * The text of `/llms.txt` on the server. Its addresses are no links: a link of
 * that file must lead to a page or a file on the canonical host.
 */
export function mcpServerNotice(origin: string): string {
    const { limit, period } = CLIENT_RATE
    return [
        `\`${new URL(MCP_PATH, origin).href}\` is a public MCP server (Streamable HTTP) for these notes. It only reads, and it needs no key and no account.`,
        `It has two tools: \`search\` finds the commands and their parameters, and \`execute\` runs up to ${String(STEPS)} of them in one call: find notes by the words of their title or of an alias, read a note, follow its links and backlinks, list the notes of a type or a tag, read a canvas. No command searches the text of the notes.`,
        `One caller has ${count(limit)} requests in ${count(period)} seconds and ${count(CALLS_PER_CLIENT)} calls of \`execute\` in a day (UTC); all the callers together have ${count(CALLS_PER_DAY)}.`,
        `The server card: \`${new URL(MCP_SERVER_CARD_PATH, origin).href}\`.`
    ].join(' ')
}
