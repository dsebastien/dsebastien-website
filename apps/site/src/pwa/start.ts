// The start of the PWA on every page with scripts (issue 109, R118), in the
// module of the loader of the palette (`components/PaletteLoader.astro`). It
// holds the least that must run on each page:
// - the registration of the service worker at `load`, so the worker costs
//   nothing before the first paint (R57);
// - the catcher of `beforeinstallprompt`: it stops the banner of the browser
//   (no banner, R118), keeps the event under `INSTALL_PROMPT` and says so
//   with the event `INSTALL_CHANGE`.
// The palette (`install.ts`) and the script of the Appearance panel
// (`installItemScript` of `appearance.ts`) read the offer.

/**
 * The service worker of the site (`SERVICE_WORKER_PATH` of the resolver,
 * whose module this one does not load: it goes with the loader of every page).
 */
export const SERVICE_WORKER = '/-/sw.js'

/** The key (`Symbol.for`) of the kept event `beforeinstallprompt` on the window. */
export const INSTALL_PROMPT = 'notes.install'

/** The event on the window when the offer changes. */
export const INSTALL_CHANGE = 'notes-install'

/** Starts the PWA on a page. */
export function startPwa(window: Window): void {
    const key = Symbol.for(INSTALL_PROMPT)
    const keep = (event?: Event): void => {
        event?.preventDefault()
        Object.assign(window, { [key]: event })
        window.dispatchEvent(new (window as Window & typeof globalThis).Event(INSTALL_CHANGE))
    }
    window.addEventListener('beforeinstallprompt', keep)
    window.addEventListener('appinstalled', () => {
        keep()
    })
    const register = (): void => {
        const workers = (window.navigator as Partial<Navigator>).serviceWorker
        workers?.register(SERVICE_WORKER, { scope: '/' }).catch(() => 0)
    }
    if (window.document.readyState === 'complete') register()
    else window.addEventListener('load', register)
}
