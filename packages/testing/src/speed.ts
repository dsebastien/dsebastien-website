// The check of a spec that guards the speed of code (issue 308). A limit in
// milliseconds fails on a slow or a busy machine with no change of the code.
// So such a spec counts the work (reads, listings) where it can: a count is
// the same on every machine. Where no count sees the slow code, it compares
// the growth of the time, with `expectLinear()`.

/** The steps of the CPU clock of a process, in milliseconds: 1/64 s on Windows, far less elsewhere. */
const CPU_CLOCK_STEP = 16

/**
 * The time of a run in milliseconds, without the time that other processes
 * had the CPU: on a shared CPU, a run of 60 ms can wait 200 ms for its turns.
 */
async function workTime(run: () => unknown): Promise<number> {
    const cpu = process.cpuUsage()
    const start = performance.now()
    await run()
    const wall = performance.now() - start
    const { user, system } = process.cpuUsage(cpu)
    return Math.min(wall, (user + system) / 1000 + CPU_CLOCK_STEP)
}

/**
 * Checks that the time of `run` grows with the size of its work, not with the
 * square of it: four times the size takes less than eight times as long (4
 * times when it is linear, 16 times when it is quadratic), plus 50 ms for the
 * steps of the clocks. `run` gets the scale, 1 or 4, and makes work of that
 * size. Make its data before, and choose a size at which the slow code takes
 * 100 ms or more at scale 1: the 50 ms hide a shorter one.
 *
 * It sees a changed growth, never code that is some times slower at every
 * size: a count sees that.
 */
export async function expectLinear(run: (scale: 1 | 4) => unknown): Promise<void> {
    const time = (scale: 1 | 4): Promise<number> => workTime(() => run(scale))
    // The first run warms the code up. Then the best of three runs at each
    // size: a busy machine slows one run, rarely all three.
    await time(1)
    const limit = 8 * Math.min(await time(1), await time(1), await time(1)) + 50
    let four = await time(4)
    // The first run within the limit settles it: the best can only be lower.
    for (let again = 0; again < 2 && four >= limit; again += 1) {
        four = Math.min(four, await time(4))
    }
    if (four >= limit) {
        throw new Error(
            `the time grows faster than the work: ${four.toFixed(0)} ms for four times the work, with a limit of ${limit.toFixed(0)} ms`
        )
    }
}
