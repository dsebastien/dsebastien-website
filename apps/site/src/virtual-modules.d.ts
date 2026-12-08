// The modules that the build makes (`page-script.ts`, issue 232).
declare module 'virtual:page-script' {
    /** The address of the shared script of the pages, with the hash of its text. */
    export const PAGE_SCRIPT_PATH: string
}
