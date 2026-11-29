import { SITE_NAME } from '../site.ts'
import { APP_BACKGROUND, BAR_COLORS } from '../styles/themes/aurora-bar.ts'

// The web app manifest of the site (issue 109, R118): the name, the icons and
// the colors of the app that a reader installs. A manifest has one color of
// each kind: the dark mode, the default of the site (MODE-01). The light mode
// comes from the page: its `theme-color` elements, one per mode (issue 133),
// which an installed app follows too.

/** The short name, under the icon of a home screen: about 12 characters show. */
export const SHORT_NAME = 'Seb’s Notes'

/** The addresses of the icons of the build (`src/icons/`). */
export interface ManifestIcons {
    /** The vector icon, the mark of the site. */
    readonly vector: string
    readonly png192: string
    readonly png512: string
}

/**
 * The manifest of the site. The icon fills its square, and its mark is inside
 * the safe zone of a mask (the circle of 80 percent of the width), so the
 * PNG of 512 pixels is also the maskable icon.
 */
export function webManifest(icons: ManifestIcons): Record<string, unknown> {
    return {
        name: SITE_NAME,
        short_name: SHORT_NAME,
        description: 'The public notes of Sébastien Dubois.',
        lang: 'en',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: BAR_COLORS.dark,
        background_color: APP_BACKGROUND.dark,
        icons: [
            { src: icons.vector, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
            { src: icons.png192, sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: icons.png512, sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: icons.png512, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
    }
}
