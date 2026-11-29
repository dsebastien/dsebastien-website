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
    /** The maskable icon: the mark at 80 percent of the canvas, on the background of the icon. */
    readonly maskable: string
}

/**
 * The manifest of the site. The icons fill their square. A mask of a home
 * screen can cut everything outside a circle of 80 percent of the width, so
 * the maskable icon is a file of its own (`icon-maskable-512.png`): the
 * whole mark, its ring too, scaled to 80 percent around the center, inside
 * that safe zone.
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
            { src: icons.maskable, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
    }
}
