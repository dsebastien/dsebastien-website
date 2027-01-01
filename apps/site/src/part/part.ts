// A part of the site under a prefix (prototype of issue 309): the variable
// `SITE_PART` is `fr` for the build of the French part, and absent for the
// site of today. The build makes every address as for the root; the last
// steps of the build put the prefix in front (`prefix.ts`), and the Worker of
// the part takes it away from a request (`worker/part-worker.ts`).

/** The variable that names the part of a build. */
export const PART_VARIABLE = 'SITE_PART'

/** The variable of the folder of the output of a part. */
export const PART_OUTPUT_VARIABLE = 'SITE_PART_OUTPUT'

/** A part of the site. */
export interface SitePart {
    /** The language of its pages, and its first path segment. */
    readonly language: 'fr'
    /** What stands before each of its addresses: `/fr`. */
    readonly prefix: '/fr'
}

/** The part of a build, or `undefined` for the site at the root. */
export function partOfBuild(
    environment: Readonly<Record<string, string | undefined>> = process.env
): SitePart | undefined {
    const value = environment[PART_VARIABLE] ?? ''
    if (value === '') return undefined
    if (value !== 'fr') throw new Error(`${PART_VARIABLE} is "${value}": it must be empty or "fr"`)
    return { language: 'fr', prefix: '/fr' }
}
