import type * as PanZoom from './pan-zoom.ts'
import type { Action, LiveBoard } from './pan-zoom.ts'

// The script that a page with a canvas loads (prototype of issue 82): it
// shows the buttons of each canvas, and loads the zoom and the pan at the
// first use of one of them. Without it, the page is the static board and the
// list, and nothing is missing but the buttons.

const ACTIONS: ReadonlySet<string> = new Set(['in', 'out', 'fit', 'full'])

function isAction(value: string | undefined): value is Action {
    return value !== undefined && ACTIONS.has(value)
}

for (const canvas of document.querySelectorAll<HTMLElement>('[data-canvas]')) {
    const controls = canvas.querySelector<HTMLElement>('[data-canvas-controls]')
    if (controls === null) continue
    controls.hidden = false
    let live: Promise<LiveBoard | undefined> | undefined
    controls.addEventListener('click', (event) => {
        const button =
            event.target instanceof Element
                ? event.target.closest<HTMLElement>('[data-canvas-action]')
                : null
        const action = button?.dataset['canvasAction']
        if (!isAction(action)) return
        const first = live === undefined
        // The address is computed, so the bundler keeps the file apart.
        live ??= (
            import(new URL('pan-zoom.js', import.meta.url).href) as Promise<typeof PanZoom>
        ).then((module) => module.start(canvas))
        void live.then((started) => {
            // The first use starts with the whole canvas in the box; "fit" is that view.
            if (!(first && action === 'fit')) started?.act(action)
            canvas.dataset['canvasLive'] = 'true'
        })
    })
}
