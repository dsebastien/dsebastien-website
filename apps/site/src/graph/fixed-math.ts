// The logarithm, the sine and the cosine of the layout of the graph (issue
// 152). `Math.log`, `Math.sin` and `Math.cos` may differ in their last bit
// from one JavaScript engine to another, and the layout must give the same
// bytes everywhere: these functions use only the four operations, which IEEE
// 754 rounds the same way on every engine, and a fixed number of steps.

const LN2 = 0.6931471805599453
const SQRT2 = 1.4142135623730951
const TWO_PI = 6.283185307179586

/** The natural logarithm: `Math.log` within 1e-12, the same bits on every engine. */
export function fixedLog(value: number): number {
    if (Number.isNaN(value) || value < 0) return Number.NaN
    if (value === 0) return -Infinity
    if (value === Infinity) return Infinity
    // value = mantissa * 2^exponent, with the mantissa in [√½, √2): exact steps.
    let mantissa = value
    let exponent = 0
    while (mantissa >= 2) {
        mantissa /= 2
        exponent += 1
    }
    while (mantissa < 1) {
        mantissa *= 2
        exponent -= 1
    }
    if (mantissa > SQRT2) {
        mantissa /= 2
        exponent += 1
    }
    // ln(m) = 2 atanh(s), s = (m - 1) / (m + 1), |s| < 0.18: 20 terms of the series.
    const s = (mantissa - 1) / (mantissa + 1)
    const square = s * s
    let term = s
    let sum = 0
    for (let odd = 1; odd < 40; odd += 2) {
        sum += term / odd
        term *= square
    }
    return 2 * sum + exponent * LN2
}

/** An angle brought into [-π, π]. */
function reduced(angle: number): number {
    return angle - Math.round(angle / TWO_PI) * TWO_PI
}

/** The sine: `Math.sin` within 1e-12 for the angles of the layout, the same bits on every engine. */
export function fixedSin(angle: number): number {
    const x = reduced(angle)
    const square = x * x
    let term = x
    let sum = 0
    // The Taylor series to x^31 / 31!: below 1e-18 on [-π, π].
    for (let power = 1; power < 33; power += 2) {
        sum += term
        term = (-term * square) / ((power + 1) * (power + 2))
    }
    return sum
}

/** The cosine: `Math.cos` within 1e-12 for the angles of the layout, the same bits on every engine. */
export function fixedCos(angle: number): number {
    const x = reduced(angle)
    const square = x * x
    let term = 1
    let sum = 0
    for (let power = 0; power < 32; power += 2) {
        sum += term
        term = (-term * square) / ((power + 1) * (power + 2))
    }
    return sum
}
