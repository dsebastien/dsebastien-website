// The labels of the note types on the site (decision R61, issue 49): the
// word of the title of a page, the type badge and the name of a type hub. The
// Starter Kit gives a plural display name only, so the site keeps its own
// table: a singular label, a plural label, and whether the type is a media
// type (its type tag is under `type/media/` in the vault), which puts its hub
// in the library (NAV-03). A type that is not in the table uses the display
// name of the Starter Kit for both labels. The author corrects the table.

/** The labels of one note type. */
export interface TypeLabel {
    /** The label of one note: the badge and the word of the title. */
    readonly one: string
    /** The label of the type hub. */
    readonly many: string
    /** True when the hub of the type is in the library. */
    readonly media: boolean
}

/** What the site knows of a note type: its canonical name and its display name in the Starter Kit. */
export interface SiteNoteType {
    readonly name: string
    readonly displayName: string
}

function label(one: string, many: string, media = false): TypeLabel {
    return { one, many, media }
}

/** The labels of the note types of the author, by canonical name. */
export const TYPE_LABELS: Readonly<Record<string, TypeLabel>> = {
    'ai-wiki-articles': label('AI wiki article', 'AI wiki articles'),
    'anime': label('Anime', 'Anime', true),
    'board-game-items': label('Board game item', 'Board game items', true),
    'board-games': label('Board game', 'Board games', true),
    'book-notes': label('Book', 'Books'),
    'comic-albums': label('Comic', 'Comics', true),
    'comic-series': label('Comic series', 'Comic series', true),
    'dots': label('Dot', 'Dots'),
    'expressions': label('Expression', 'Expressions'),
    'folder-notes': label('Folder note', 'Folder notes'),
    'guitar-arrangements': label('Guitar arrangement', 'Guitar arrangements'),
    'guitar-chords': label('Guitar chord', 'Guitar chords'),
    'guitar-strumming-patterns': label('Strumming pattern', 'Strumming patterns'),
    'knowii-event-recordings': label('Knowii event recording', 'Knowii event recordings'),
    'knowii-event-transcripts': label('Knowii event transcript', 'Knowii event transcripts'),
    'literature-notes': label('Literature note', 'Literature notes'),
    'manga': label('Manga', 'Manga', true),
    'maps-of-content': label('Map of content', 'Maps of content'),
    'movies': label('Movie', 'Movies', true),
    'music-albums': label('Album', 'Albums', true),
    'music-artists': label('Music artist', 'Music artists'),
    'music-recordings': label('Music recording', 'Music recordings', true),
    'music-theory': label('Music theory', 'Music theory'),
    'music-works': label('Music work', 'Music works'),
    'own-articles': label('Article', 'Articles'),
    'own-books': label('My book', 'My books'),
    'own-news': label('News', 'News'),
    'own-newsletters': label('Newsletter', 'Newsletters'),
    'own-poems': label('My poem', 'My poems'),
    'own-products': label('Product', 'Products'),
    'own-quotes': label('My quote', 'My quotes'),
    'own-stories': label('My story', 'My stories'),
    'permanent-notes': label('Permanent note', 'Permanent notes'),
    'personal-notes': label('Personal note', 'Personal notes'),
    'persons': label('Person', 'People'),
    'poems': label('Poem', 'Poems'),
    'quotes': label('Quote', 'Quotes'),
    'tv-seasons': label('TV season', 'TV seasons', true),
    'tv-shows': label('TV show', 'TV shows', true),
    'video-games': label('Video game', 'Video games', true)
}

/** The labels of a note type: from the table, else the display name of the Starter Kit. */
export function typeLabelOf(type: SiteNoteType): TypeLabel {
    return Object.hasOwn(TYPE_LABELS, type.name)
        ? (TYPE_LABELS[type.name] ?? label(type.displayName, type.displayName))
        : label(type.displayName, type.displayName)
}

/**
 * The family of a note type (issue 140, decision R112): the type badge takes
 * the color of its family. `others` is the family of every type that no
 * family names, also a new type, so a new type needs no change of the code.
 */
export const TYPE_FAMILIES = [
    'knowledge',
    'work',
    'reading',
    'screen',
    'music',
    'people',
    'others'
] as const

export type TypeFamily = (typeof TYPE_FAMILIES)[number]

/** The name of each family, as the filters of the graph show it (issue 52). */
export const TYPE_FAMILY_LABELS: Readonly<Record<TypeFamily, string>> = {
    knowledge: 'Knowledge notes',
    work: 'My own work',
    reading: 'Reading',
    screen: 'Screen and games',
    music: 'Music',
    people: 'People',
    others: 'Other notes'
}

/** The note types of each family, by canonical name: the one source of the families. */
export const TYPE_FAMILY_MEMBERS: Readonly<
    Record<Exclude<TypeFamily, 'others'>, readonly string[]>
> = {
    knowledge: [
        'ai-wiki-articles',
        'dots',
        'expressions',
        'literature-notes',
        'maps-of-content',
        'permanent-notes',
        'quotes'
    ],
    work: [
        'knowii-event-recordings',
        'knowii-event-transcripts',
        'own-articles',
        'own-books',
        'own-news',
        'own-newsletters',
        'own-poems',
        'own-products',
        'own-quotes',
        'own-stories'
    ],
    reading: ['book-notes', 'comic-albums', 'comic-series', 'manga', 'poems'],
    screen: [
        'anime',
        'board-game-items',
        'board-games',
        'movies',
        'tv-seasons',
        'tv-shows',
        'video-games'
    ],
    music: [
        'guitar-arrangements',
        'guitar-chords',
        'guitar-strumming-patterns',
        'music-albums',
        'music-recordings',
        'music-theory',
        'music-works'
    ],
    people: ['music-artists', 'persons']
}

const FAMILY_OF_TYPE: ReadonlyMap<string, TypeFamily> = new Map(
    Object.entries(TYPE_FAMILY_MEMBERS).flatMap(([family, names]) =>
        names.map((name) => [name, family as TypeFamily] as const)
    )
)

/** The family of a note type by its canonical name: `others` for a type that no family names. */
export function typeFamilyOf(name: string): TypeFamily {
    return FAMILY_OF_TYPE.get(name) ?? 'others'
}

const FAMILY_OF_LABEL: ReadonlyMap<string, TypeFamily> = new Map(
    Object.entries(TYPE_LABELS).map(([name, labels]) => [labels.one, typeFamilyOf(name)] as const)
)

/**
 * The family of a note type by its singular label, for the search and the
 * palette, whose indexes hold the label only: `others` for a label that the
 * table does not have (the display name of a type that it does not know).
 */
export function typeFamilyOfLabel(label: string): TypeFamily {
    return FAMILY_OF_LABEL.get(label) ?? 'others'
}
