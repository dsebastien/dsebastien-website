// The start of the PWA on every page with scripts (issue 109, R118), in the
// module of the loader of the palette (`components/PaletteLoader.astro`). It
// holds the least that must run on each page:
// - the registration of the service worker a few seconds after `load`, so
//   its install (the fetch and the store of the shell) shares the processor
//   neither with the first paint nor with the late work of the page, such as
//   the music and its diagrams (R57); an idle callback would come too soon,
//   while the page waits for the network, and costs bytes of the loader;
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

/** The wait in ms after `load` before the registration of the worker. */
export const REGISTER_DELAY = 3_000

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
    const later = (): void => {
        window.setTimeout(register, REGISTER_DELAY)
    }
    if (window.document.readyState === 'complete') later()
    else window.addEventListener('load', later)
}
