import { AbstractInputSuggest } from 'obsidian'
import type { App } from 'obsidian'

// The completion of a field of the center: the folders of the vault for the
// folder filter (B14 of the tool study), the tags of the vault for the topics
// of the home page (R153), the property names of the vault for the hidden
// properties (R218). It offers the texts of its source that hold the
// text of the field, in any letter case.

/**
 * The texts that hold the query, in any letter case, from A to Z, after the
 * text that is the query itself: Enter takes the first one, so a name that the
 * author wrote in full is never another name that holds it.
 */
export function suggestionsOf(texts: readonly string[], query: string): string[] {
    const text = query.toLowerCase()
    const other = (one: string): number => (one.toLowerCase() === text ? 0 : 1)
    return texts
        .filter((one) => one.toLowerCase().includes(text))
        .sort((one, two) => other(one) - other(two) || one.localeCompare(two))
}

export class TextSuggest extends AbstractInputSuggest<string> {
    constructor(
        app: App,
        private readonly input: HTMLInputElement,
        /** The texts that the field offers, read when the author types. */
        private readonly source: () => readonly string[],
        private readonly chosen: () => void
    ) {
        super(app, input)
    }

    protected override getSuggestions(query: string): string[] {
        return suggestionsOf(this.source(), query)
    }

    override renderSuggestion(text: string, el: HTMLElement): void {
        el.setText(text)
    }

    override selectSuggestion(text: string): void {
        this.input.value = text
        this.chosen()
        this.close()
    }
}
