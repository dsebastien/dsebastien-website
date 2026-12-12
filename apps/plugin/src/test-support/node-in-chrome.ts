// A stand-in for the Node modules (`node:fs/promises`, `node:path`…) when the
// code of the plugin runs in a browser for a test (issue 238). The view
// imports modules that import Node, but a test of the view in Chrome never
// reaches them: each function throws, so that a test that reaches one fails
// with its name, and never passes in silence. The bundle of the test maps
// every `node:` module to this file.

/** A function of Node that a test of the view in the browser must not reach. */
function absent(name: string): () => never {
    return () => {
        throw new Error(`node:${name} is not available in the browser of the test`)
    }
}

// node:child_process
export const execFile = absent('execFile')
export const spawn = absent('spawn')

// node:crypto: a module makes an id when it loads, with the crypto of the
// browser (on a secure page: the page of the test has an https address).
export const randomUUID = (): string => globalThis.crypto.randomUUID()
export const createHash = absent('createHash')
export const createHmac = absent('createHmac')
export const timingSafeEqual = absent('timingSafeEqual')

// node:fs/promises
export const appendFile = absent('appendFile')
export const link = absent('link')
export const lstat = absent('lstat')
export const mkdir = absent('mkdir')
export const readdir = absent('readdir')
export const readFile = absent('readFile')
export const realpath = absent('realpath')
export const rename = absent('rename')
export const rm = absent('rm')
export const stat = absent('stat')
export const unlink = absent('unlink')
export const writeFile = absent('writeFile')

// node:https
export const get = absent('get')

// node:os
export const constants = { priority: {} }
export const hostname = absent('hostname')
export const setPriority = absent('setPriority')
export const uptime = absent('uptime')

// node:path
export const delimiter = ':'
export const dirname = absent('dirname')
export const isAbsolute = absent('isAbsolute')
export const join = absent('join')
export const resolve = absent('resolve')

// node:util: two modules wrap a function when they load.
export const promisify = (_wrapped: unknown): (() => never) => absent('promisify')
