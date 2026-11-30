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
