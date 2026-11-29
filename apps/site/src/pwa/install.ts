// The page side of the PWA (issue 109, R118). It runs with the loader of the
// palette, on every page with scripts (`components/PaletteLoader.astro`):
// - it registers the service worker after the page shows (`load`), so the
//   worker costs nothing before the first paint (R57);
// - it offers to install the site only when the browser can: it keeps the
//   event `beforeinstallprompt` and stops the banner of the browser (no
//   banner, R118). On iOS, which has no such event, the offer is the two
//   steps of the Share menu. The palette (`installOffer()`, `install()`) and
//   the item of the Appearance panel of a phone (`data-install`) show it.
// The palette loads later, by a dynamic import of the same build: both read
// the state of this module.

/**
 * The service worker of the site (`SERVICE_WORKER_PATH` of the resolver,
 * whose module this one does not load: it goes with the loader of every page).
 */
export const SERVICE_WORKER = '/-/sw.js'

/** The two steps of iOS, which has no prompt (R118). */
export const INSTALL_STEPS = 'To install the site, tap Share, then Add to Home Screen.'

/** How the site can be installed: by the prompt of the browser, or by the steps of iOS. */
export type InstallOffer = 'prompt' | 'steps'

/** The event `beforeinstallprompt` of Chromium. */
interface InstallPrompt extends Event {
    prompt(): Promise<unknown>
}

interface PwaState {
    readonly document: Document
    prompt: InstallPrompt | undefined
    readonly steps: boolean
}

let state: PwaState | undefined

/** True on an iPhone or an iPad (also one that names itself a Mac) outside the installed app. */
function appleMobile(window: Window): boolean {
    const { navigator } = window
    const mobile =
        /\b(?:iPhone|iPad|iPod)\b/u.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    const installed =
        (navigator as Navigator & { standalone?: boolean }).standalone === true ||
        window.matchMedia('(display-mode: standalone)').matches
    return mobile && !installed
}

/** Shows the item of the Appearance panel when there is an offer, and hides it when not. */
function showItem(current: PwaState): void {
    const item = current.document.querySelector<HTMLElement>('[data-install]')
    if (item === null) return
    item.hidden = installOffer() === undefined
    if (item.hidden) {
        const steps = item.querySelector<HTMLElement>('[data-install-steps]')
        if (steps !== null) steps.hidden = true
    }
}

/** How the site can be installed now, or `undefined` when it cannot. */
export function installOffer(): InstallOffer | undefined {
    if (state?.prompt !== undefined) return 'prompt'
    return state?.steps === true ? 'steps' : undefined
}

/**
 * Installs the site: runs the prompt of the browser (one time per event), or
 * gives the steps of iOS as a message.
 */
export async function install(): Promise<string | undefined> {
    const current = state
    if (current === undefined) return undefined
    const prompt = current.prompt
    if (prompt === undefined) return current.steps ? INSTALL_STEPS : undefined
    current.prompt = undefined
    showItem(current)
    try {
        await prompt.prompt()
    } catch {
        // A prompt that the browser refuses: the next event offers it again.
    }
    return undefined
}

/** Starts the PWA on a page. */
export function startPwa(window: Window): void {
    const { document } = window
    const current: PwaState = { document, prompt: undefined, steps: appleMobile(window) }
    state = current

    const container = (window.navigator as Partial<Navigator>).serviceWorker
    if (container !== undefined) {
        const register = (): void => {
            container.register(SERVICE_WORKER, { scope: '/' }).catch(() => undefined)
        }
        if (document.readyState === 'complete') {
            register()
        } else {
            window.addEventListener('load', register, { once: true })
        }
    }

    window.addEventListener('beforeinstallprompt', (event) => {
        // No banner of the browser: the palette and the panel offer it.
        event.preventDefault()
        current.prompt = event as InstallPrompt
        showItem(current)
    })
    window.addEventListener('appinstalled', () => {
        current.prompt = undefined
        showItem(current)
    })

    const item = document.querySelector<HTMLElement>('[data-install]')
    item?.querySelector('[data-install-button]')?.addEventListener('click', () => {
        if (current.prompt !== undefined) {
            void install()
            return
        }
        // iOS: the steps show in the panel.
        const steps = item.querySelector<HTMLElement>('[data-install-steps]')
        if (current.steps && steps !== null) steps.hidden = false
    })
    showItem(current)
}
