import type { Mode } from '../../mode.ts'

// The color of the bar of the browser in each mode of the default theme
// aurora (`theme-color`, issue 133): the surface of the header, so that the
// bar and the header are one band. `apps/site/src/design.spec.ts` checks them
// against the values of `aurora.css`.

/** The color of the bar of the browser, by mode. */
export const BAR_COLORS: Readonly<Record<Mode, string>> = {
    dark: '#1d2338',
    light: '#ffffff'
}

/**
 * The background of the pages in each mode: the color of the screen that an
 * installed app shows while it starts (the web app manifest, issue 109).
 */
export const APP_BACKGROUND: Readonly<Record<Mode, string>> = {
    dark: '#151a2c',
    light: '#f6f5fc'
}
