import { describe, expect, test } from 'bun:test'
import { pseudoFrenchBody, pseudoFrenchNote } from './pseudo-french.ts'

describe('the pseudo-French text of a note', () => {
    test('keeps the structure and changes the words', () => {
        const kept = [
            '`inline code here`',
            '[[Some Note]]',
            '![[Some Image.png|300]]',
            '![[Some Note#^block-id]]',
            '(https://example.com/some/path)',
            '<div class="some class">',
            '#some/tag',
            '$x + some$',
            '[^note]',
            '%%some comment%%'
        ]
        const line = `The garden ${kept.join(' garden ')} garden`
        const next = pseudoFrenchBody(line)
        for (const part of kept) expect(next).toContain(part)
        expect(next).not.toMatch(/\bgarden\b/u)
    })

    test('keeps code blocks, math blocks and callout marks', () => {
        const block = '```ts\nconst garden = 1\n```'
        expect(pseudoFrenchBody(block)).toBe(block)
        const math = '$$\ngarden\n$$'
        expect(pseudoFrenchBody(math)).toBe(math)
        expect(pseudoFrenchBody('> [!note] garden')).toStartWith('> [!note] garden')
        expect(pseudoFrenchBody('> ```\n> garden\n> ```')).toBe('> ```\n> garden\n> ```')
    })

    test('changes a heading and the link to it in the same way', () => {
        const heading = pseudoFrenchBody('## The water of the garden').slice('## '.length)
        expect(pseudoFrenchBody('[[Soil#The water of the garden|see here]]')).toStartWith(
            `[[Soil#${heading}|`
        )
    })

    test('is about a quarter longer on a plain text', () => {
        const text =
            'As we gain expertise, we know more and more about less and less. We keep learning, ' +
            'but we also realize how much there is still to discover. Also, we forget what it was ' +
            'like to be a beginner, and fail to understand the difficulties newcomers face.'
        const growth = pseudoFrenchBody(text).length / text.length
        expect(growth).toBeGreaterThan(1.2)
        expect(growth).toBeLessThan(1.45)
    })

    test('says its language, gets a title, and is the same each time', () => {
        const note = '---\ntags:\n  - garden\ncreated: 2031-03-14\n---\n# Soil\nWater.\n'
        const next = pseudoFrenchNote(note, 'Good soil')
        expect(next).toContain('language: fr\n')
        expect(next).toMatch(/^title: "Bonne soil/mu)
        expect(next).toContain('tags:\n  - garden\ncreated: 2031-03-14\n')
        expect(pseudoFrenchNote(note, 'Good soil')).toBe(next)
        expect(pseudoFrenchNote(note, 'Good soil', 'second')).not.toBe(next)
    })

    test('leaves a note that is in French already', () => {
        const note = '---\nlanguage: fr\n---\nUn jardin.\n'
        expect(pseudoFrenchNote(note, 'Jardin')).toBe(note)
    })
})
