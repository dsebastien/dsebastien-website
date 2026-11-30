// Takes the screenshots of the prototype with Chrome through the DevTools
// protocol (headless Chrome gets the size of a phone wrong from the command
// line). Needs the server of `serve.ts` running.
//
//     bun prototypes/graph-layout/shoot.ts <list file> <output folder>
//
// Each line of the list: `name width height phone|desktop query`, for example
// `B-phone-dark 390 844 phone v=B&theme=dark`.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9252
const [listPath, output] = [process.argv[2], process.argv[3]]
if (listPath === undefined || output === undefined)
    throw new Error('usage: shoot.ts <list> <output>')
mkdirSync(output, { recursive: true })
const shots = (await Bun.file(listPath).text())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
        const [name = '', width = '0', height = '0', kind = 'desktop', query = ''] =
            line.split(/\s+/)
        return {
            name,
            width: Number(width),
            height: Number(height),
            phone: kind === 'phone',
            query
        }
    })

const chrome = Bun.spawn(
    [
        CHROME,
        '--headless=new',
        `--remote-debugging-port=${String(PORT)}`,
        `--user-data-dir=${join(output, '..', 'chrome-profile')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--hide-scrollbars',
        'about:blank'
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)

const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms)
    })

try {
    let target: string | undefined
    for (let attempt = 0; attempt < 50 && target === undefined; attempt += 1) {
        try {
            const list = (await (await fetch(`http://127.0.0.1:${String(PORT)}/json`)).json()) as {
                type: string
                webSocketDebuggerUrl: string
            }[]
            target = list.find((each) => each.type === 'page')?.webSocketDebuggerUrl
        } catch {
            await wait(200)
        }
    }
    if (target === undefined) throw new Error('Chrome did not start')
    const socket = new WebSocket(target)
    await new Promise((resolve) => {
        socket.addEventListener('open', resolve, { once: true })
    })
    let id = 0
    const pending = new Map<number, (value: unknown) => void>()
    socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as {
            id?: number
            result?: unknown
            error?: unknown
        }
        if (message.id !== undefined) {
            pending.get(message.id)?.(message.error === undefined ? message.result : message)
            pending.delete(message.id)
        }
    })
    const send = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        id += 1
        const sent = id
        return new Promise<T>((resolve) => {
            pending.set(sent, (value) => {
                resolve(value as T)
            })
            socket.send(JSON.stringify({ id: sent, method, params }))
        })
    }
    await send('Page.enable')
    for (const shot of shots) {
        await send('Emulation.setDeviceMetricsOverride', {
            width: shot.width,
            height: shot.height,
            deviceScaleFactor: shot.phone ? 2 : 1,
            mobile: shot.phone
        })
        await send('Emulation.setTouchEmulationEnabled', {
            enabled: shot.phone,
            maxTouchPoints: shot.phone ? 5 : 0
        })
        await send('Emulation.setEmulatedMedia', {
            features: [
                { name: 'hover', value: shot.phone ? 'none' : 'hover' },
                { name: 'pointer', value: shot.phone ? 'coarse' : 'fine' },
                { name: 'any-pointer', value: shot.phone ? 'coarse' : 'fine' }
            ]
        })
        await send('Page.navigate', { url: `http://localhost:4152/?${shot.query}` })
        let ready = false
        for (let attempt = 0; attempt < 200 && !ready; attempt += 1) {
            await wait(150)
            const result = await send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
                expression: "document.body?.dataset.settled === 'true'",
                returnByValue: true
            })
            ready = result.result?.value === true
        }
        await wait(400)
        const picture = await send<{ data: string }>('Page.captureScreenshot', { format: 'png' })
        await Bun.write(join(output, `${shot.name}.png`), Buffer.from(picture.data, 'base64'))
        process.stdout.write(`${shot.name}${ready ? '' : ' (not settled)'}\n`)
    }
    socket.close()
} finally {
    chrome.kill()
}
