// The pool of the reads of a run (issue 151). One file operation costs about
// 0.5 ms in the window of Obsidian against about 0.05 ms in Bun, so a check
// that reads 20,000 notes one after the other waits minutes. The reads run
// side by side, at most `POOL_LIMIT` at once; the results come in the order
// of the inputs, so nothing that the parity rule compares depends on the
// order in which the reads end.

/** The most tasks of one pool that run at once. */
export const POOL_LIMIT = 32

/**
 * Runs the task of each item, at most `limit` at once, and gives each result
 * to `take` in the order of the inputs. A task starts only when the result
 * `limit` places before it was taken, so the pool holds at most `limit`
 * results that wait for their turn. The first error in the order of the
 * inputs (of a task or of `take`) stops the rest: no task starts after it,
 * the pool waits for the running ones, and throws it. That is the error that
 * a loop of one item at a time throws.
 */
export async function eachInPool<T, R>(
    items: readonly T[],
    task: (item: T, index: number) => Promise<R>,
    take: (result: R, index: number) => void,
    limit = POOL_LIMIT
): Promise<void> {
    const window: Promise<R>[] = []
    let next = 0
    const start = (): void => {
        const index = next
        next += 1
        const item = items[index] as T
        // A task that throws at once is an error of its item.
        const running = (async () => await task(item, index))()
        // Handled here: the loop below awaits it in its turn.
        running.catch(() => undefined)
        window.push(running)
    }
    while (next < items.length && window.length < limit) {
        start()
    }
    try {
        for (let index = 0; index < items.length; index += 1) {
            const result = await (window.shift() as Promise<R>)
            if (next < items.length) {
                start()
            }
            take(result, index)
        }
    } catch (error) {
        await Promise.allSettled(window)
        throw error
    }
}

/** The results of the task of each item, in the order of the inputs, as `eachInPool` runs them. */
export async function mapInPool<T, R>(
    items: readonly T[],
    task: (item: T, index: number) => Promise<R>,
    limit = POOL_LIMIT
): Promise<R[]> {
    const results: R[] = []
    await eachInPool(
        items,
        task,
        (result) => {
            results.push(result)
        },
        limit
    )
    return results
}

/**
 * The most bytes that the reads of the hashes of the attachments hold at once
 * (issue 151): one attachment can have 100 MB.
 */
export const BYTES_LIMIT = 64 * 1024 * 1024

/**
 * `mapInPool` with a bound on the weight of the items whose results are not
 * taken yet: a task starts only when its weight fits under `most` beside the
 * ones that run, or when it is the only one. Results in the order of the
 * inputs, and the first error in that order, as `eachInPool`.
 */
export async function mapWithinWeight<T, R>(
    items: readonly T[],
    weightOf: (item: T) => number,
    most: number,
    task: (item: T, index: number) => Promise<R>,
    limit = POOL_LIMIT
): Promise<R[]> {
    const results: R[] = []
    const window: { running: Promise<R>; weight: number }[] = []
    let held = 0
    let next = 0
    const fits = (): boolean => {
        if (next >= items.length || window.length >= limit) {
            return false
        }
        return window.length === 0 || held + weightOf(items[next] as T) <= most
    }
    const start = (): void => {
        const index = next
        next += 1
        const item = items[index] as T
        const weight = weightOf(item)
        const running = (async () => await task(item, index))()
        running.catch(() => undefined)
        held += weight
        window.push({ running, weight })
    }
    try {
        while (results.length < items.length) {
            while (fits()) {
                start()
            }
            const first = window.shift() as { running: Promise<R>; weight: number }
            const result = await first.running
            held -= first.weight
            results.push(result)
        }
    } catch (error) {
        await Promise.allSettled(window.map((one) => one.running))
        throw error
    }
    return results
}
