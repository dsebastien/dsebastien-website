import { INSTALL_CHANGE, INSTALL_PROMPT } from './start.ts'

// The offer to install the site (issue 109, R118), for the palette, which
// loads at its first opening. The loader keeps the event of the browser
// (`start.ts`); on iOS, which has no such event, the offer is the two steps of
// the Share menu. `appleMobile()` is also the text of a function of the
// script of the Appearance panel (`installItemScript` of `appearance.ts`), so
// it names nothing outside of itself.

/** The two steps of iOS, which has no prompt (R118). */
export const INSTALL_STEPS =
    'To install the site, tap Share (or …, then Share), then Add to Home Screen.'

/** How the site can be installed: by the prompt of the browser, or by the steps of iOS. */
export type InstallOffer = 'prompt' | 'steps'

/** The event `beforeinstallprompt` of Chromium. */
interface InstallPrompt extends Event {
    prompt(): Promise<unknown>
}

/** True on an iPhone or an iPad (also one that names itself a Mac) outside the installed app. */
export function appleMobile(window: Window): boolean {
    const { navigator } = window
    const mobile =
        /\b(?:iPhone|iPad|iPod)\b/u.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    const installed =
        (navigator as Navigator & { standalone?: boolean }).standalone === true ||
        window.matchMedia('(display-mode: standalone)').matches
    return mobile && !installed
}

/** The event that the loader kept, if any. */
function promptOf(window: Window): InstallPrompt | undefined {
    return (window as unknown as Record<symbol, InstallPrompt | undefined>)[
        Symbol.for(INSTALL_PROMPT)
    ]
}

/** How the site can be installed now, or `undefined` when it cannot. */
export function installOffer(window: Window): InstallOffer | undefined {
    if (promptOf(window) !== undefined) return 'prompt'
    return appleMobile(window) ? 'steps' : undefined
}

/**
 * Installs the site: runs the prompt of the browser (one time per event), or
 * gives the steps of iOS as a message.
 */
export async function install(window: Window): Promise<string | undefined> {
    const prompt = promptOf(window)
    if (prompt === undefined) return appleMobile(window) ? INSTALL_STEPS : undefined
    Object.assign(window, { [Symbol.for(INSTALL_PROMPT)]: undefined })
    window.dispatchEvent(new (window as Window & typeof globalThis).Event(INSTALL_CHANGE))
    try {
        await prompt.prompt()
    } catch {
        // A prompt that the browser refuses: the next event offers it again.
    }
    return undefined
}
