// The limits of the MCP server of the site (issue 23, MCP-02, MCP-06), each
// with its reason. Every limit of the server is here.

/** Steps of one call of `execute`: enough for a search, a filter and a read, several times. */
export const STEPS = 10

/** Rows that one step gives: a page of a list of the site holds the same number. */
export const ROWS_PER_STEP = 100

/** Rows of all the steps of a call: three full lists, and the answer stays small. */
export const ROWS_PER_CALL = 300

/** Rows of a list when the caller asks for no number. */
export const ROWS_BY_DEFAULT = 20

/** Rows that a list leaves out from its start: the recent lists of the site end at the same number. */
export const ROWS_SKIPPED = 1000

/** Notes and canvases in full of one call: a few, never a bulk read (MCP-06, AGENT-10). */
export const FULL_NOTES = 3

/** Bytes of the text of one note, or of the Markdown form of one canvas: about 98 notes of 100 fit whole. The answer names the page of a longer one. */
export const NOTE_BYTES = 24 * 1024

/**
 * Bytes of the file of one canvas: the answer holds it as JSON in JSON, which
 * can double it, so one file always fits in an answer. It is never cut.
 */
export const CANVAS_JSON_BYTES = 48 * 1024

/** Bytes of the body of a request: ten steps with a full filter each take about half. */
export const REQUEST_BYTES = 32 * 1024

/**
 * Bytes of the response of a call, as they go out: three notes of the largest
 * size, and rows. An agent reads no more at once.
 */
export const ANSWER_BYTES = 120_000

/** Characters of a query, a tag, a type or a value to compare with. */
export const TEXT_LENGTH = 200

/** Characters of the path of a note: three times the longest path of the site. */
export const PATH_LENGTH = 1000

/** Conditions of one filter. */
export const CONDITIONS = 5

/**
 * Reads of the site in one call. A request of the host has 32 Worker
 * invocations at most: this one, one of the daily cap, and these leave ten free.
 */
export const SITE_READS = 20

/** Redirects of a note that a read follows: an old path, then an alias. */
export const REDIRECTS = 2

/** Time of all the reads of one call, in milliseconds: a site that hangs never holds a call. */
export const SITE_TIME = 15_000

/**
 * Loads of the graph that an isolate does at the same time. One takes about
 * 15 MB while it runs, and an isolate has 128 MB.
 */
export const LOADS_AT_ONCE = 3

/**
 * Time in which the load of another call can end, in milliseconds. A load takes
 * well below a second. After it, a call that waits for the same data loads it
 * itself: the host can stop the first call when its client leaves.
 */
export const LOAD_TIME = 5000

/** Time between two looks of a call at a load that it waits for, in milliseconds. */
export const LOAD_LOOK = 25

/**
 * CPU time of one request, in milliseconds. A call that loads the graph of the
 * site takes about 40, and one that has it a few: this stops a call that runs wild.
 */
export const CPU_MS = 300

/** Requests of one client address in a period of seconds: one a second, for an agent that works or a few behind one address. */
export const CLIENT_RATE = { limit: 60, period: 60 } as const

/** Calls of `execute` of all the callers in a UTC day: the most that the server can cost. */
export const CALLS_PER_DAY = 25_000

/**
 * Calls of `execute` of one client in a UTC day (an IPv4 address, or an IPv6
 * /56): less than a tenth of the day, so one client alone never closes the
 * server for the others. It is no guard against many addresses: 13 IPv4
 * addresses can use up the day, and so can one IPv6 /48, which has 256 shares.
 * That is accepted: the total of the day bounds the cost.
 */
export const CALLS_PER_CLIENT = 2000

/**
 * Buckets that the clients of a day are counted in. The count of a bucket
 * names no client: many addresses have the same one. It is also the most rows
 * that the shares of a day take, whatever the other limits are.
 */
export const CLIENT_BUCKETS = 4096

/** Time in which the rate limit or the daily cap must answer, in milliseconds: it takes some tens. */
export const COUNT_TIME = 3000
