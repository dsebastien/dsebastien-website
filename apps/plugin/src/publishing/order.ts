// The order of texts in the canonical form (documentation/Canonical Form.md).
// The Rust twin is `cli/src/order.rs`. Change both in the same commit.

/**
 * Compares two texts by their code points: the order of the canonical form.
 *
 * Never use the default sort for a list that the parity rule compares. It
 * compares UTF-16 units, so it puts a character above U+FFFF (most emoji)
 * before the characters U+E000 to U+FFFF. Rust compares the bytes of UTF-8,
 * which is the order of the code points.
 *
 * A path is compared as one text, the slash included.
 */
export function compareCodePoints(one: string, two: string): number {
    // The short way (R124): the first UTF-16 unit that differs. When neither
    // of the two is half of a surrogate pair, it is the code point at that
    // place in both texts, so its difference is the one of the code points.
    const length = Math.min(one.length, two.length)
    let index = 0
    while (index < length && one.charCodeAt(index) === two.charCodeAt(index)) {
        index += 1
    }
    if (index === length) {
        // A half of a surrogate pair at the end of the shorter text can be a
        // pair in the longer one: one other code point.
        if (length > 0 && isSurrogate(one.charCodeAt(length - 1))) {
            return compareEachCodePoint(one, two)
        }
        // The text that ends first comes first.
        return (one.length > length ? 1 : 0) - (two.length > length ? 1 : 0)
    }
    const left = one.charCodeAt(index)
    const right = two.charCodeAt(index)
    if (!isSurrogate(left) && !isSurrogate(right)) {
        return left - right
    }
    return compareEachCodePoint(one, two)
}

/** True for a UTF-16 unit that is half of a surrogate pair. */
function isSurrogate(unit: number): boolean {
    return unit >= 0xd800 && unit <= 0xdfff
}

/**
 * `compareCodePoints` one code point at a time: the same order and the same
 * numbers, in less code. The site imports this one, so that the short way of
 * `compareCodePoints` adds no bytes to a page (the first opening of the
 * command palette has a budget of bytes).
 */
export function compareEachCodePoint(one: string, two: string): number {
    const first = one[Symbol.iterator]()
    const second = two[Symbol.iterator]()
    for (;;) {
        const left = first.next()
        const right = second.next()
        if (left.done === true || right.done === true) {
            // The text that ends first comes first.
            return (left.done === true ? 0 : 1) - (right.done === true ? 0 : 1)
        }
        const difference = (left.value.codePointAt(0) ?? 0) - (right.value.codePointAt(0) ?? 0)
        if (difference !== 0) {
            return difference
        }
    }
}

/** A copy of the texts in the order of the canonical form. */
export function sortByCodePoint(texts: readonly string[]): string[] {
    return [...texts].sort(compareCodePoints)
}
