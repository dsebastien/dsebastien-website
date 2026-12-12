// The icons of the note header (issue 187): the actions of the row, the items
// of the More sheet and the items of the Share menu draw the same pictures, so
// each picture is written once. The line icons are 24 by 24 with a stroke of
// 2; the marks of the networks are filled and have their own view box.

/** A picture of the note header. */
export interface NoteIcon {
    /** The `viewBox` of the picture. */
    readonly viewBox: string
    /** Filled marks (the networks and the dots of More) or line drawings. */
    readonly filled: boolean
    /** The inner markup of the SVG element. */
    readonly markup: string
}

const line = (markup: string): NoteIcon => ({ viewBox: '0 0 24 24', filled: false, markup })

export const NOTE_ICONS = {
    outline: line("<path d='M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01'></path>"),
    properties: line("<path d='M4 4h7l9 9-7 7-9-9zM8 8h.01'></path>"),
    graph: line(
        "<path d='M10 11 6.5 7.5M14 11l3.5-3.5M12 14.5V18'></path><circle cx='12' cy='12' r='2.5'></circle><circle cx='5' cy='6' r='2'></circle><circle cx='19' cy='6' r='2'></circle><circle cx='12' cy='20' r='2'></circle>"
    ),
    reader: line(
        "<path d='M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2zM22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z'></path>"
    ),
    settings: line(
        "<path d='M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4'></path>"
    ),
    folders: line("<path d='M3 6h6l2 2h10v11H3z'></path>"),
    download: line("<path d='M12 3v12M7 10l5 5 5-5M5 21h14'></path>"),
    share: line(
        "<circle cx='18' cy='5' r='3'></circle><circle cx='6' cy='12' r='3'></circle><circle cx='18' cy='19' r='3'></circle><path d='M8.6 13.5l6.8 4M15.4 6.5l-6.8 4'></path>"
    ),
    copy: line(
        "<path d='M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1'></path>"
    ),
    more: {
        viewBox: '0 0 24 24',
        filled: true,
        markup: "<circle cx='5' cy='12' r='2'></circle><circle cx='12' cy='12' r='2'></circle><circle cx='19' cy='12' r='2'></circle>"
    },
    X: {
        viewBox: '0 0 24 24',
        filled: true,
        markup: "<path d='M16.99 0h2.87l-6.27 7.17L21 18.6h-6.01l-4.55-5.93L5.03 18.6H2.17l6.71-7.66L1.76 0h6.16l4.11 5.39L16.99 0zm-1.04 16.74h1.59L6.92 1.9H5.22l10.73 14.84z'></path>"
    },
    LinkedIn: {
        viewBox: '0 0 24 24',
        filled: true,
        markup: "<path d='M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z'></path>"
    },
    Bluesky: {
        viewBox: '0 0 600 600',
        filled: true,
        markup: "<path d='m135.72 44.03c66.496 49.921 138.02 151.14 164.28 205.46 26.262-54.316 97.782-155.54 164.28-205.46 47.98-36.021 125.72-63.892 125.72 24.795 0 17.712-10.155 148.79-16.111 170.07-20.703 73.984-96.144 92.854-163.25 81.433 117.3 19.964 147.14 86.092 82.697 152.22-122.39 125.59-175.91-31.511-189.63-71.766-2.514-7.3797-3.6904-10.832-3.7077-7.8964-.0174-2.9357-1.1937.51669-3.7077 7.8964-13.714 40.255-67.233 197.36-189.63 71.766-64.444-66.128-34.605-132.26 82.697-152.22-67.108 11.421-142.55-7.4491-163.25-81.433-5.9562-21.282-16.111-152.36-16.111-170.07 0-88.687 77.742-60.816 125.72-24.795z'></path>"
    },
    Facebook: {
        viewBox: '0 0 24 24',
        filled: true,
        markup: "<path d='M23.998 11.999C23.998 5.372 18.626 0 11.999 0 5.372 0 0 5.372 0 11.999c0 5.989 4.388 10.953 10.124 11.853v-8.385H7.078v-3.468h3.046V9.356c0-3.008 1.792-4.669 4.532-4.669 1.313 0 2.686.234 2.686.234v2.953h-1.513c-1.491 0-1.956.925-1.956 1.874v2.251h3.328l-.532 3.469h-2.796v8.385c5.736-.9 10.124-5.864 10.124-11.853z'></path>"
    }
} as const satisfies Record<string, NoteIcon>

/** The name of a picture of the note header. */
export type NoteIconName = keyof typeof NOTE_ICONS
