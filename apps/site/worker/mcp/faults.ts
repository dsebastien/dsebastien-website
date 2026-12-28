// The faults that a caller of the MCP server reads (issue 23). A message is
// written by the server, for an agent: what is wrong and what to do. It holds
// no text of the caller and nothing of the inside. Any other error reaches the
// caller as "internal error" only.

/** A fault with a message for the caller. */
export abstract class Fault extends Error {}

/** The call is wrong, or passes a limit: the same call fails again. */
export class FaultOfCaller extends Fault {}

/** The site cannot answer now: the same call can work later. */
export class FaultOfSite extends Fault {}
