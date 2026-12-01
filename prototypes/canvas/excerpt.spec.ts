import { describe, expect, test } from 'bun:test'
import { cardTextLimit, startOf } from './excerpt.ts'

describe('cardTextLimit', () => {
    test('a small card takes the least, a large card what its box can show', () => {
        expect(cardTextLimit({ width: 300, height: 200 })).toBe(500)
        expect(cardTextLimit({ width: 800, height: 1000 })).toBe(3200)
    })
})

describe('startOf', () => {
    test('a short note is whole, without its properties and without its title', () => {
        const note =
            '---\ntags:\n  - garden\n---\n# Mulch\n\nA layer of straw.\n\nIt stops weeds.\n'
        expect(startOf(note, 'Mulch', 600)).toEqual({
            text: 'A layer of straw.\n\nIt stops weeds.',
            cut: false
        })
    })

    test('a long note stops after the block that reaches the limit', () => {
        const note = ['First block of words.', 'Second block of words.', 'Third block.'].join(
            '\n\n'
        )
        expect(startOf(note, 'Any', 30)).toEqual({
            text: 'First block of words.\n\nSecond block of words.',
            cut: true
        })
    })

    test('a first heading that is not the title of the note stays', () => {
        expect(startOf('# Another title\n\nText.', 'Mulch', 600).text).toBe(
            '# Another title\n\nText.'
        )
    })

    test('a block of code is never cut in two, also with an empty line in it', () => {
        const note = 'Intro.\n\n```sh\nwater\n\nmulch\n```\n\nAfter the code.'
        expect(startOf(note, 'Any', 10)).toEqual({
            text: 'Intro.\n\n```sh\nwater\n\nmulch\n```',
            cut: true
        })
    })

    test('reads carriage returns and a byte order mark', () => {
        expect(
            startOf('\uFEFF---\r\na: b\r\n---\r\n# Mulch\r\n\r\nStraw.\r\n', 'Mulch', 600)
        ).toEqual({
            text: 'Straw.',
            cut: false
        })
    })

    test('the title goes also when the text follows it with no empty line', () => {
        expect(startOf('# Mulch\nA layer of straw.\n\nMore.', 'Mulch', 600).text).toBe(
            'A layer of straw.\n\nMore.'
        )
    })

    test('a note with no text gives no text', () => {
        expect(startOf('---\na: b\n---\n', 'Mulch', 600)).toEqual({ text: '', cut: false })
    })
})
