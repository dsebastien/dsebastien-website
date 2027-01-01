import { describe, expect, test } from 'bun:test'
import { checkTranslation, isRefused, type CheckInput, type Finding } from './check.ts'

// The check of a translation, tried on texts written by hand. Every text is
// invented. The good translations give no finding; each break is made on
// purpose on a good one and must be refused by its rule.

/** The no-break space, which French puts before `: ; ? !` and inside its quotation marks. */
const NBSP = '\u00a0'

/** French text with `¤` for each no-break space, so that the eye can read it. */
function french(text: string): string {
    return text.replaceAll('¤', NBSP)
}

const ENGLISH = `---
# How the shed works
aliases:
  - Rain garden
  - Water garden
created: 2026-03-04T08:15
tags:
  - garden/water
  - type/article
title: How a rain garden drinks a storm
description: "A rain garden holds 1,250.5 litres of water: here is how I built mine with [[Maud Tillon]]."
rating: 4.5
cover: "[[garden.png]]"
topics:
---

# How a rain garden drinks a storm

A rain garden is a **shallow bowl** full of plants. It takes the water of the [[Roof|roof]] and gives it back to the ground in 24 to 48 hours. ^first-idea

I built mine in 2019 with [[Maud Tillon]], for about $1,250.50, and it has worked *every single winter* since. See [[Soil#Clay and sand]] and #garden/water for more[^1].

## Key ideas

- The bowl is 30 cm deep
- It needs three kinds of plants:
    1. Plants that like wet feet, such as [[Iris]]
    2. Plants that accept ~~anything~~ a dry week
- [ ] Measure the slope again
- [x] Ask the neighbors about the old pipe ^pipe
-
- Run \`flow --rate 12\` before you dig

The water goes down by 20% each hour. ==🔴Never== build it near a wall, and keep ==a free path== for the overflow. %%check the number%%

> [!warning]- Before you dig
> Call the water company first. They answer within 2 days.
> > [!tip] A cheap test
> > Dig a hole, fill it with water and look at it the next day.

## My favorite quotes

> "The garden is a slow machine that turns rain into silence."
> — Orla Vance

> Write your plan on paper first. A plan on a screen never gets wet.

Most people ask the same question. They want to know how much it costs to maintain.

- "A puddle is only a lake that has not read the plan."
- The second point has no quote at all

## Numbers

| Plant | Price | Notes for [[Iris\\|the iris]] |
| ----- | :---: | --- |
| Iris | $4.20 | Likes the middle of the bowl |
| Sedge \\| rush | $3 | Grows 1.5 m high |
| Aster | $12 | |

The pump of version 1.14.4 moves $v = 3.5 \\times 10^2$ litres, as the formula shows:

$$
Q = A \\cdot v
$$

\`\`\`mermaid
graph TD
    A[Rain] -->|runs down| B(Roof)
    B --> C{Is it full?}
    C -->|yes| D[Overflow]
\`\`\`

1. Dig the bowl

    \`\`\`bash
    # count the buckets
    echo "12 buckets"
    \`\`\`

2. Fill it with sand, then look at the picture below

![[garden.png|300]]
![A drawing of the bowl|200](https://example.org/bowl.png)

LINK [[The first storm]]
LINK https://example.org/storm

## Key ideas

Press <kbd>Ctrl</kbd> and <kbd>S</kbd> to save. The sensor costs 3 to 5 dollars and lasts for 10,000 hours<!-- old sensor -->.

<div class="note">
<p>The gauge in the pipe is <b>always</b> right.</p>
</div>

<!-- SerializedQuery: LIST FROM #garden -->
- [[Soil]]
- [[Iris]]
<!-- SerializedQuery END -->

#### A small level

The sensor reads the level in the bowl once per minute^[It sleeps the rest of the time.]. Read [the full guide](https://example.org/guide "Guide") or the [notes of the builder][builder].

\`BUTTON[count]\`

***

[builder]: https://example.org/builder

[^1]: The book of Orla Vance explains the idea in chapter 7.
    It also has a good drawing.
`

const FRENCH = french(`---
# How the shed works
aliases:
  - Rain garden
  - Water garden
created: 2026-03-04T08:15
tags:
  - garden/water
  - type/article
title: Comment un jardin de pluie boit un orage
description: "Un jardin de pluie retient 1¤250,5 litres d'eau¤: voici comment j'ai construit le mien avec [[Maud Tillon]]."
rating: 4.5
cover: "[[garden.png]]"
topics:
language: fr
---

# Comment un jardin de pluie boit un orage

Un jardin de pluie est une **cuvette peu profonde** pleine de plantes. Il prend l'eau du [[Roof|toit]] et la rend au sol en 24 à 48 heures. ^first-idea

J'ai construit le mien en 2019 avec [[Maud Tillon]], pour environ 1¤250,50¤$, et il marche *chaque hiver* depuis. Pour aller plus loin, voir #garden/water et [[Soil#Clay and sand|l'argile et le sable]][^1].

## Idées clés

- La cuvette a une profondeur de 30¤cm
- Il lui faut trois sortes de plantes¤:
    1. Des plantes qui aiment avoir les pieds dans l'eau, comme [[Iris|l'iris]]
    2. Des plantes qui acceptent ~~tout~~ une semaine sèche
- [ ] Mesurer encore la pente
- [x] Demander aux voisins où passe le vieux tuyau ^pipe
-
- Lance \`flow --rate 12\` avant de creuser

L'eau descend de 20¤% par heure. Ne le construis ==🔴jamais== près d'un mur, et garde ==un passage libre== pour le trop-plein. %%check the number%%

> [!warning]- Avant de creuser
> Appelle d'abord la compagnie des eaux. Elle répond en 2 jours.
> > [!tip] Un test pas cher
> > Creuse un trou, remplis-le d'eau et regarde-le le lendemain.

## Mes citations préférées

> "The garden is a slow machine that turns rain into silence."
> — Orla Vance

> [!translation] Traduction
> «¤Le jardin est une machine lente qui change la pluie en silence.¤»

> Écris d'abord ton plan sur du papier. Un plan sur un écran ne se mouille jamais.

La plupart des gens posent la même question. Ils veulent savoir combien coûte l'entretien.

- "A puddle is only a lake that has not read the plan."
  > [!translation] Traduction
  > «¤Une flaque n'est qu'un lac qui n'a pas lu le plan.¤»
- Le deuxième point n'a pas de citation

## Chiffres

| Plante | Prix | Notes pour [[Iris\\|l'iris]] |
| ----- | :---: | --- |
| Iris | 4,20¤$ | Aime le milieu de la cuvette |
| Laîche \\| jonc | 3¤$ | Atteint 1,5¤m de haut |
| Aster | 12¤$ | |

La pompe de la version 1.14.4 déplace $v = 3.5 \\times 10^2$ litres, comme le montre la formule¤:

$$
Q = A \\cdot v
$$

\`\`\`mermaid
graph TD
    A[Pluie] -->|coule| B(Toit)
    B --> C{C'est plein¤?}
    C -->|oui| D[Trop-plein]
\`\`\`

1. Creuse la cuvette

    \`\`\`bash
    # count the buckets
    echo "12 buckets"
    \`\`\`

2. Remplis-la de sable, puis regarde l'image ci-dessous

![[garden.png|300]]
![Un dessin de la cuvette|200](https://example.org/bowl.png)

LINK [[The first storm|Le premier orage]]
LINK https://example.org/storm

## Idées clés

Appuie sur <kbd>Ctrl</kbd> et <kbd>S</kbd> pour enregistrer. Le capteur coûte de 3 à 5 dollars et dure 10¤000 heures<!-- old sensor -->.

<div class="note">
<p>La jauge du tuyau a <b>toujours</b> raison.</p>
</div>

<!-- SerializedQuery: LIST FROM #garden -->
- [[Soil]]
- [[Iris]]
<!-- SerializedQuery END -->

#### Un petit niveau

Le capteur lit le niveau dans la cuvette une fois par minute^[Il dort le reste du temps.]. Lis [le guide complet](https://example.org/guide "Guide") ou les [notes du constructeur][builder].

\`BUTTON[count]\`

***

[builder]: https://example.org/builder

[^1]: Le livre d'Orla Vance explique l'idée au chapitre 7.
    Il contient aussi un bon dessin.
`)

const ARTICLE: CheckInput = {
    source: ENGLISH,
    result: FRENCH,
    from: 'en',
    to: 'fr',
    kind: 'note',
    noteType: 'own-articles'
}

const SHORT_FRENCH = french(`---
tags:
  - garden
language: fr
---

## Pourquoi un compost¤?

Le compost nourrit la terre et il ne coûte rien. Il faut environ 1¤500 litres de déchets pour remplir mon bac, et 6 mois de patience.

> «¤La terre n'oublie jamais ce que tu lui donnes.¤»
> — Orla Vance

- Ajoute des feuilles sèches chaque semaine
- Retourne le tas avec une [[Fourche]]
`)

const SHORT_ENGLISH = `---
tags:
  - garden
title: Compost for beginners
language: en
---

## Why make compost?

Compost feeds the soil and it costs nothing. You need about 1,500 litres of waste to fill my bin, and 6 months of patience.

> «\u00a0La terre n'oublie jamais ce que tu lui donnes.\u00a0»
> — Orla Vance

> [!translation] Translation
> "The soil never forgets what you give it."

- Add dry leaves every week
- Turn the heap with a [[Fourche|fork]]
`

const COMPOST: CheckInput = {
    source: SHORT_FRENCH,
    result: SHORT_ENGLISH,
    from: 'fr',
    to: 'en',
    kind: 'note',
    noteType: 'permanent-notes'
}

const CANVAS = JSON.stringify(
    {
        nodes: [
            {
                id: 'a1f0',
                type: 'text',
                text: '# The plan\n\nDig the bowl before the **first** storm. See [[Soil]].\n\n- It takes 3 days\n- Ask for help',
                x: -120,
                y: 40,
                width: 320,
                height: 200,
                color: '4'
            },
            {
                id: 'b2e9',
                type: 'file',
                file: 'Garden/Soil.md',
                x: 300,
                y: 40,
                width: 320,
                height: 200
            },
            {
                id: 'c3d8',
                type: 'link',
                url: 'https://example.org/rain',
                x: 0,
                y: 400,
                width: 300,
                height: 90
            },
            {
                id: 'd4c7',
                type: 'group',
                label: 'What we do in spring',
                x: -200,
                y: 0,
                width: 900,
                height: 520
            }
        ],
        edges: [
            {
                id: 'e5b6',
                fromNode: 'a1f0',
                fromSide: 'right',
                toNode: 'b2e9',
                toSide: 'left',
                label: 'depends on'
            }
        ]
    },
    undefined,
    '\t'
)

const CANVAS_RESULT = CANVAS.replace('# The plan', '# Le plan')
    .replace(
        'Dig the bowl before the **first** storm. See [[Soil]].',
        'Creuse la cuvette avant le **premier** orage. Voir [[Soil|le sol]].'
    )
    .replace('It takes 3 days', 'Il faut 3 jours')
    .replace('Ask for help', "Demande de l'aide")
    .replace('What we do in spring', 'Ce que nous faisons au printemps')
    .replace('depends on', 'dépend de')

const DRAWING: CheckInput = {
    source: CANVAS,
    result: CANVAS_RESULT,
    from: 'en',
    to: 'fr',
    kind: 'canvas'
}

/** The findings as lines, for a test that fails. */
function lines(findings: readonly Finding[]): string[] {
    return findings.map(
        ({ level, rule, where, message }) => `${level} ${rule} (${where}): ${message}`
    )
}

/** The text with one part replaced. It fails when the text does not have the part. */
function change(text: string, before: string, after: string): string {
    const part = french(before)
    expect(text).toContain(part)
    const changed = text.replace(part, () => french(after))
    expect(changed).not.toBe(text)
    return changed
}

describe('a good translation', () => {
    for (const [name, input] of [
        ['a note from English to French', ARTICLE],
        ['a note from French to English', COMPOST],
        ['a canvas from English to French', DRAWING]
    ] as const) {
        test(`${name} gives no finding`, () => {
            expect(lines(checkTranslation(input))).toEqual([])
        })
    }
})

/** A break of a good translation: its name, the rule that refuses it, and the change. */
type Break = readonly [name: string, rule: string, before: string, after: string]

/** Each break changes one part of the French note. */
const BREAKS: readonly Break[] = [
    // Links
    ['one letter of a link target', 'links', '[[Roof|toit]]', '[[Root|toit]]'],
    ['a translated link target', 'links', '[[Roof|toit]]', '[[Toit]]'],
    ['a translated heading of a link', 'links', '[[Soil#Clay and sand|', '[[Soil#Argile et sable|'],
    ['a link that is text now', 'links', '[[Roof|toit]]', 'toit'],
    ['a link that lost its text', 'links', '[[Roof|toit]]', '[[Roof]]'],
    ['a link written two times', 'links', '[[Roof|toit]]', '[[Roof|toit]] ([[Roof|toit]])'],
    [
        'one letter of an address',
        'links',
        'https://example.org/guide ',
        'https://example.org/guides '
    ],
    ['the title of a Markdown link', 'links', '"Guide")', '"Le guide")'],
    [
        'the name of a reference link',
        'links',
        '[notes du constructeur][builder]',
        '[notes du constructeur][constructeur]'
    ],
    [
        'the address of a link definition',
        'links',
        '[builder]: https://example.org/builder',
        '[builder]: https://example.org/build'
    ],
    ['the keyword of a link card', 'links', 'LINK [[The first storm', 'LIEN [[The first storm'],
    ['a link of a frozen query', 'links', '- [[Soil]]', '- [[Sol]]'],
    // Embeds
    ['the size of an embed', 'embeds', '![[garden.png|300]]', '![[garden.png|200]]'],
    ['the address of an image', 'embeds', 'org/bowl.png)', 'org/cuvette.png)'],
    ['the size of an image', 'embeds', 'cuvette|200]', 'cuvette]'],
    ['an embed that is a link now', 'embeds', '![[garden.png|300]]', '[[garden.png|300]]'],
    ['the text of an image that is gone', 'empty', '![Un dessin de la cuvette|200]', '![|200]'],
    // Code, math, HTML, comments, diagrams
    ['a word of inline code', 'code', '`flow --rate 12`', '`flow --débit 12`'],
    ['inline code without its signs', 'code', '`flow --rate 12`', 'flow --rate 12'],
    ['a translated comment of a code block', 'code', '# count the buckets', '# compte les seaux'],
    ['the indentation of a code block', 'code', '    echo "12 buckets"', '     echo "12 buckets"'],
    ['the language of a code block', 'code', '```bash', '```sh'],
    ['a button', 'code', '`BUTTON[count]`', '`BOUTON[count]`'],
    ['a decimal sign in math', 'math', '$v = 3.5 ', '$v = 3,5 '],
    ['a letter of a math block', 'math', 'Q = A', 'D = A'],
    ['a math block with one sign only', 'math', '$$\nQ', '$\nQ'],
    ['an HTML tag that is gone', 'html', '<kbd>S</kbd>', 'S'],
    ['an HTML tag that does not close', 'html', '<kbd>S</kbd>', '<kbd>S'],
    ['a class of an HTML block', 'html', 'class="note"', 'class="remarque"'],
    ['a tag in an HTML block that is gone', 'html', '<b>toujours</b>', 'toujours'],
    ['a translated comment', 'comments', '%%check the number%%', '%%vérifier le nombre%%'],
    ['a comment that shows as text', 'comments', '%%check the number%%', 'check the number'],
    ['a comment with one sign only', 'comments', 'number%%', 'number%'],
    ['a translated HTML comment', 'comments', '<!-- old sensor -->', '<!-- vieux capteur -->'],
    ['the query of a frozen list', 'comments', 'LIST FROM #garden', 'LIST FROM #jardin'],
    ['an arrow of a diagram', 'diagram', 'B --> C', 'B --- C'],
    ['a node of a diagram', 'diagram', '-->|oui| D[', '-->|oui| E['],
    ['the form of a node of a diagram', 'diagram', 'B(Toit)', 'B[Toit]'],
    ['a line of a diagram that is gone', 'diagram', "    B --> C{C'est plein¤?}\n", ''],
    // Ids, tags, footnotes
    ['a block id that is gone', 'ids', ' ^first-idea', ''],
    ['a translated block id', 'ids', '^first-idea', '^premiere-idee'],
    ['a block id inside the text', 'ids', 'tuyau ^pipe', '^pipe tuyau'],
    ['a translated tag', 'tags', '#garden/water et', '#jardin/eau et'],
    ['a tag that is text now', 'tags', 'voir #garden/water', 'voir garden/water'],
    ['a footnote reference written two times', 'footnotes', 'sable]][^1].', 'sable]][^1].[^1]'],
    ['a footnote reference that is gone', 'footnotes', 'sable]][^1].', 'sable]].'],
    ['the name of a footnote', 'footnotes', '[^1]: Le livre', '[^2]: Le livre'],
    [
        'a footnote in the text that is text now',
        'footnotes',
        'minute^[Il dort le reste du temps.]',
        'minute (il dort le reste du temps)'
    ],
    // Headings
    ['the level of a heading', 'headings', '## Chiffres', '### Chiffres'],
    ['a heading that is a paragraph now', 'headings', '## Chiffres', 'Chiffres'],
    ['a heading too many', 'headings', '## Chiffres\n', '## Chiffres\n\n## Autres chiffres\n'],
    ['a heading that is gone', 'headings', '#### Un petit niveau\n\n', ''],
    // Lists
    ['the state of a task', 'lists', '- [ ] Mesurer', '- [x] Mesurer'],
    ['a task that is a simple item now', 'lists', '- [ ] Mesurer', '- Mesurer'],
    ['an item in two', 'lists', 'une profondeur de 30¤cm', 'une profondeur\n- de 30¤cm'],
    ['an item that is gone', 'lists', '- La cuvette a une profondeur de 30¤cm\n', ''],
    ['the empty item that is gone', 'lists', '^pipe\n-\n', '^pipe\n'],
    ['the depth of an item', 'lists', '    2. Des plantes', '2. Des plantes'],
    [
        'numbers that are points now',
        'lists',
        "    1. Des plantes qui aiment avoir les pieds dans l'eau, comme [[Iris|l'iris]]\n    2.",
        "    - Des plantes qui aiment avoir les pieds dans l'eau, comme [[Iris|l'iris]]\n    -"
    ],
    // Tables
    ['a table row that is gone', 'tables', '| Aster | 12¤$ | |\n', ''],
    ['two cells in one', 'tables', '| Iris | 4,20¤$ |', '| Iris 4,20¤$ |'],
    ['a bar with no escape', 'tables', 'Laîche \\| jonc', 'Laîche | jonc'],
    ['the alignment of a column', 'tables', '| ----- | :---: | --- |', '| ----- | --- | --- |'],
    ['an empty cell', 'empty', '| Laîche \\| jonc |', '| |'],
    // Callouts
    ['a translated type of a callout', 'callouts', '[!warning]-', '[!attention]-'],
    ['the fold sign of a callout', 'callouts', '[!warning]-', '[!warning]+'],
    ['a fold sign that is gone', 'callouts', '[!warning]-', '[!warning]'],
    [
        'a callout inside another one that is gone',
        'callouts',
        '> > [!tip] Un test pas cher\n',
        '> > Un test pas cher\n'
    ],
    [
        'the depth of a callout',
        'callouts',
        '> > [!tip] Un test pas cher\n> > Creuse',
        '>\n> [!tip] Un test pas cher\n> Creuse'
    ],
    // Marks
    ['a bold that is gone', 'marks', '**cuvette peu profonde**', 'cuvette peu profonde'],
    ['a bold that does not close', 'marks', '**cuvette peu profonde**', '**cuvette peu profonde'],
    ['an italic that is bold now', 'marks', '*chaque hiver*', '**chaque hiver**'],
    ['a struck text that is gone', 'marks', '~~tout~~', 'tout'],
    ['a highlight that is gone', 'marks', '==un passage libre==', 'un passage libre'],
    ['the color of a highlight', 'marks', '==🔴jamais==', '==🟢jamais=='],
    ['a color sign that is gone', 'marks', '==🔴jamais==', '==jamais=='],
    // Numbers
    ['one digit of a year', 'numbers', 'en 2019 avec', 'en 2018 avec'],
    ['a number that is gone', 'numbers', 'une profondeur de 30¤cm', 'une bonne profondeur'],
    ['a number that is new', 'numbers', 'Un test pas cher', 'Un test à 5 euros'],
    ['a decimal sign that moved', 'numbers', '1¤250,50¤$', '12¤505,0¤$'],
    ['thousands read as decimals', 'numbers', '10¤000 heures', '10 heures'],
    ['another currency', 'numbers', '4,20¤$', '4,20¤€'],
    ['a percent sign that is gone', 'numbers', '20¤% par heure', '20 par heure'],
    ['the numbers of a version', 'numbers', '1.14.4', '1.14.5'],
    ['a version written as a number', 'numbers', '1.14.4', '1,14,4'],
    ['a number of a property', 'numbers', 'retient 1¤250,5 litres', 'retient 1¤205,5 litres'],
    // Properties
    ['the value of a property', 'properties', 'rating: 4.5', 'rating: 4,5'],
    ['a translated alias', 'properties', '- Rain garden', '- Jardin de pluie'],
    [
        'the order of two properties',
        'properties',
        'rating: 4.5\ncover: "[[garden.png]]"',
        'cover: "[[garden.png]]"\nrating: 4.5'
    ],
    ['a property that is gone', 'properties', 'topics:\n', ''],
    ['a property that is new', 'properties', 'topics:\n', 'topics:\nsummary: Un jardin\n'],
    ['a translated name of a property', 'properties', 'rating: 4.5', 'note: 4.5'],
    [
        'a comment of the properties',
        'properties',
        '# How the shed works',
        '# Comment marche la cabane'
    ],
    [
        'the quotes of a value',
        'properties',
        'created: 2026-03-04T08:15',
        'created: "2026-03-04T08:15"'
    ],
    [
        'an empty description',
        'properties',
        /description: .*/u.exec(FRENCH)?.[0] ?? '',
        'description:'
    ],
    [
        'a description that the reader refuses',
        'properties',
        /description: .*/u.exec(FRENCH)?.[0] ?? '',
        'description: Un jardin : le mien avec [[Maud Tillon]] et 1250.5'
    ],
    ['the wrong language', 'properties', 'language: fr', 'language: en'],
    ['no language', 'properties', 'language: fr\n', ''],
    // Missing and added text
    [
        'a paragraph that is gone',
        'missing',
        "La plupart des gens posent la même question. Ils veulent savoir combien coûte l'entretien.\n\n",
        ''
    ],
    [
        'a paragraph that is new',
        'added',
        '## Chiffres\n',
        '## Chiffres\n\nVoici les prix du marché.\n'
    ],
    ['a paragraph in two', 'added', 'la même question. Ils', 'la même question.\n\nIls'],
    [
        'the lines of a paragraph in one',
        'lines',
        'LINK [[The first storm|Le premier orage]]\nLINK',
        'LINK [[The first storm|Le premier orage]] LINK'
    ],
    [
        'most of a paragraph',
        'missing',
        "La plupart des gens posent la même question. Ils veulent savoir combien coûte l'entretien.",
        'Une question.'
    ],
    ['an empty translation', 'empty', '## Chiffres', '##'],
    ['an empty translation in HTML', 'empty', '<b>toujours</b>', '<b></b>'],
    ['a rule that is gone', 'rules', '***\n\n', ''],
    // Language
    [
        'a paragraph in English',
        'language',
        "La plupart des gens posent la même question. Ils veulent savoir combien coûte l'entretien.",
        'Most people ask the same question. They want to know how much it costs to maintain.'
    ],
    [
        'one sentence in English',
        'language',
        "Ils veulent savoir combien coûte l'entretien.",
        'They want to know how much it costs to maintain.'
    ],
    [
        'an item in English',
        'language',
        'Demander aux voisins où passe le vieux tuyau',
        'Ask the neighbors about the old pipe'
    ],
    [
        'a description in English',
        'language',
        "Un jardin de pluie retient 1¤250,5 litres d'eau¤: voici comment j'ai construit le mien avec",
        'A rain garden holds 1,250.5 litres of water: here is how I built mine with'
    ],
    [
        'a title of a callout in English',
        'language',
        'Avant de creuser',
        'Before you dig this is what you do'
    ],
    [
        'a footnote in English',
        'language',
        "Le livre d'Orla Vance explique l'idée au chapitre 7.",
        'The book of Orla Vance explains the idea in chapter 7.'
    ],
    [
        'a text of an HTML block in English',
        'language',
        'La jauge du tuyau a <b>toujours</b> raison.',
        'The gauge in the pipe is <b>always</b> right.'
    ],
    // Quotes
    [
        'the original of a quote',
        'quote',
        '> "The garden is a slow machine that turns rain into silence."',
        '> «¤Le jardin est une machine lente qui change la pluie en silence.¤»'
    ],
    ['one word of the original of a quote', 'quote', 'a slow machine', 'a quiet machine'],
    [
        'a quote with no translation',
        'quote',
        '\n> [!translation] Traduction\n> «¤Le jardin est une machine lente qui change la pluie en silence.¤»\n',
        ''
    ],
    [
        'a translation of a quote in English',
        'quote',
        '«¤Le jardin est une machine lente qui change la pluie en silence.¤»',
        'The garden is a slow engine that makes the rain silent.'
    ],
    [
        'a translation that is the original',
        'quote',
        '«¤Le jardin est une machine lente qui change la pluie en silence.¤»',
        '"The garden is a slow machine that turns rain into silence."'
    ],
    [
        'an empty translation of a quote',
        'empty',
        '> «¤Le jardin est une machine lente qui change la pluie en silence.¤»\n',
        '>\n'
    ],
    [
        'the title of the translation of a quote',
        'quote',
        '> [!translation] Traduction\n> «¤Le',
        '> [!translation] Translation\n> «¤Le'
    ],
    [
        'a fold sign on the translation of a quote',
        'quote',
        '> [!translation] Traduction\n> «¤Le',
        '> [!translation]- Traduction\n> «¤Le'
    ],
    [
        'a link in the translation of a quote',
        'quote',
        '«¤Le jardin est',
        '«¤Le [[Garden|jardin]] est'
    ],
    ['code in the translation of a quote', 'quote', '«¤Le jardin est', '«¤Le `jardin` est'],
    [
        'a paragraph too many in the translation of a quote',
        'quote',
        'la pluie en silence.¤»\n',
        'la pluie en silence.¤»\n>\n> Ceci est un autre paragraphe du livre.\n'
    ],
    [
        'the author in the translation of a quote',
        'quote',
        'la pluie en silence.¤»\n',
        'la pluie en silence.¤»\n>\n> — Orla Vance\n'
    ],
    [
        'no empty line before the translation of a quote',
        'quote',
        '> — Orla Vance\n\n> [!translation]',
        '> — Orla Vance\n> [!translation]'
    ],
    [
        'a translation after the words of the author',
        'quote',
        'Un plan sur un écran ne se mouille jamais.\n',
        "Un plan sur un écran ne se mouille jamais.\n\n> [!translation] Traduction\n> Écris d'abord ton plan.\n"
    ],
    [
        'a translation with no quote before it',
        'quote',
        '## Chiffres\n',
        '## Chiffres\n\n> [!translation] Traduction\n> Des chiffres.\n'
    ],
    ['the original of a quoted item', 'quote', '- "A puddle is only', '- "A pond is only'],
    [
        'a quoted item with no translation',
        'quote',
        "\n  > [!translation] Traduction\n  > «¤Une flaque n'est qu'un lac qui n'a pas lu le plan.¤»",
        ''
    ],
    // Leftovers of a program
    ['a mark of a program', 'leftover', 'est une **cuvette', 'est une <a1>**cuvette'],
    ['an end mark of a program', 'leftover', 'pleine de plantes.', 'pleine de plantes</a1>.'],
    ['an empty mark of a program', 'leftover', "J'ai construit", "<x3/>J'ai construit"],
    ['a mark of a program in a cell', 'leftover', '| Aime le milieu', '| <k2>Aime le milieu'],
    [
        'a mark of a program in a property',
        'leftover',
        'boit un orage\ndescription',
        'boit un orage <k2>\ndescription'
    ],
    ['a broken byte', 'leftover', 'Idées clés', 'Id\uFFFDes clés'],
    ['a line end as text', 'marks', 'Ils veulent savoir', '\\nIls veulent savoir']
]

describe('a break of a good translation is refused', () => {
    for (const [name, rule, before, after] of BREAKS) {
        test(`${rule}: ${name}`, () => {
            const findings = checkTranslation({ ...ARTICLE, result: change(FRENCH, before, after) })
            expect(isRefused(findings)).toBe(true)
            expect(
                findings.filter(({ level }) => level === 'refuse').map((one) => one.rule)
            ).toContain(rule)
        })
    }
})

/** The paragraph or the line of the French note that starts with this text. */
function lineOf(start: string): string {
    const line = FRENCH.split('\n').find((one) => one.startsWith(french(start)))
    if (line === undefined) throw new Error(`no line starts with ${start}`)
    return line
}

/** The two parts of a text, each in the place of the other. */
function swap(text: string, one: string, two: string): string {
    expect(text).toContain(one)
    expect(text).toContain(two)
    const swapped = text
        .split(one)
        .map((part) => part.replace(two, () => one))
        .join(two)
    expect(swapped).not.toBe(text)
    return swapped
}

function refusedRules(input: CheckInput): string[] {
    return checkTranslation(input)
        .filter(({ level }) => level === 'refuse')
        .map(({ rule }) => rule)
}

describe('a part in another place is refused', () => {
    test('links: a link in the next paragraph', () => {
        const moved = change(
            change(FRENCH, " l'eau du [[Roof|toit]]", " l'eau"),
            'le mien en 2019',
            'le mien sous le [[Roof|toit]] en 2019'
        )
        const findings = checkTranslation({ ...ARTICLE, result: moved })
        // One finding for each of the two paragraphs.
        expect(findings.filter(({ rule }) => rule === 'links')).toHaveLength(2)
        expect(isRefused(findings)).toBe(true)
    })

    test('headings: two headings of two levels', () => {
        const result = swap(FRENCH, '## Chiffres\n', '#### Un petit niveau\n')
        expect(refusedRules({ ...ARTICLE, result })).toContain('headings')
    })

    test('headings: two headings of one level that look like the other one are a doubt', () => {
        const source = '---\na: 1\n---\n\n# N\n\n## Examples\n\nOne.\n\n## Architecture\n\nTwo.\n'
        const good =
            '---\na: 1\nlanguage: fr\n---\n\n# N\n\n## Exemples\n\nUn.\n\n## Architecture\n\nDeux.\n'
        const input: CheckInput = { ...ARTICLE, source, result: good }
        expect(lines(checkTranslation(input))).toEqual([])
        const findings = checkTranslation({
            ...input,
            result: swap(good, '## Exemples', '## Architecture')
        })
        expect(findings.map(({ level, rule }) => `${level} ${rule}`)).toEqual(['doubt headings'])
    })

    test('tables: two rows', () => {
        const result = swap(FRENCH, lineOf('| Iris'), lineOf('| Aster'))
        expect(refusedRules({ ...ARTICLE, result })).toContain('numbers')
    })

    test('numbers: two numbers of two items', () => {
        const source = '- It has 3 rooms\n- It has 4 doors\n'
        const result = '- Elle a 4 pièces\n- Elle a 3 portes\n'
        expect(
            refusedRules({
                ...ARTICLE,
                source: `---\ntitle: N\n---\n${source}`,
                result: `---\ntitle: N\nlanguage: fr\n---\n${result}`
            })
        ).toEqual(['numbers', 'numbers'])
    })

    test('embeds: the order of two images', () => {
        const source = 'See ![[one.png]] and ![[two.png]] here.\n'
        const result = 'Voir ![[two.png]] et ![[one.png]] ici.\n'
        expect(
            refusedRules({
                ...ARTICLE,
                source: `---\ntitle: N\n---\n${source}`,
                result: `---\ntitle: N\nlanguage: fr\n---\n${result}`
            })
        ).toEqual(['embeds'])
    })
})

/** A small note in both languages, with the properties that the contract asks for. */
function small(source: string, result: string, more: Partial<CheckInput> = {}): CheckInput {
    return {
        ...ARTICLE,
        source: `---\ntitle: Notes\n---\n${source}\n`,
        result: `---\ntitle: Notes\nlanguage: fr\n---\n${french(result)}\n`,
        ...more
    }
}

describe('the source language is found where it hides', () => {
    test('a whole section is in English, in short pieces', () => {
        const section = [
            '## The steps',
            '- Dig the bowl',
            '- Look at the plan',
            '- Fill it with sand',
            '- Add the plants'
        ].join('\n')
        const input = small(`Hello there.\n\n${section}`, `Bonjour à tous.\n\n${section}`)
        expect(refusedRules(input)).toContain('language')
    })

    test('the whole note is in English', () => {
        const result = ENGLISH.replace('topics:\n', 'topics:\nlanguage: fr\n')
        expect(refusedRules({ ...ARTICLE, result })).toContain('language')
    })

    test('a French paragraph in an English note', () => {
        const result = change(
            SHORT_ENGLISH,
            'Compost feeds the soil and it costs nothing.',
            'Le compost nourrit la terre et il ne coûte rien.'
        )
        expect(refusedRules({ ...COMPOST, result })).toContain('language')
    })

    test('a description with no letter of French', () => {
        const input = small('Text.', 'Texte.')
        const description = 'description: This is what the garden does when it rains.\n'
        expect(
            refusedRules({
                ...input,
                source: input.source.replace('title', `${description}title`),
                result: input.result.replace('title', `${description}title`)
            })
        ).toContain('language')
    })
})

/** The level and the rule of each finding. */
function levels(input: CheckInput): string[] {
    return checkTranslation(input).map(({ level, rule }) => `${level} ${rule}`)
}

const PAPER = 'How the roots of a willow find the water: The role of clay in the life of a garden'

describe('the name of a work that stays in its language is no refusal', () => {
    for (const [name, source, result, expected] of [
        [
            'a title after a colon',
            `#todo explore research paper: ${PAPER}`,
            `#todo explorer l'article de recherche¤: ${PAPER}`,
            ['doubt language']
        ],
        [
            'a title after a colon, with the spaces of French',
            `Read this book: ${PAPER}`,
            `Lire ce livre¤: ${PAPER.replace(':', '¤:')}`,
            ['doubt language']
        ],
        [
            'a title after a word that the two languages share',
            `Article: ${PAPER}`,
            `Article¤: ${PAPER}`,
            ['doubt language']
        ],
        [
            'a title in quotation marks after one word',
            `Read "${PAPER}"`,
            `Lire «¤${PAPER}¤»`,
            ['doubt language']
        ],
        [
            'a long title in italic',
            `I liked *${PAPER}* last winter.`,
            `J'ai aimé *${PAPER}* l'hiver dernier.`,
            ['doubt language']
        ],
        [
            'a short title in italic',
            'I liked *The bowl that is full of rain* last winter.',
            "J'ai aimé *The bowl that is full of rain* l'hiver dernier.",
            []
        ],
        [
            'a title that is the text of a link',
            `Read the paper [${PAPER}](https://example.org/a) today.`,
            `Lis l'article [${PAPER}](https://example.org/a) aujourd'hui.`,
            []
        ],
        [
            'a short name inside a line',
            'Other name: Mud in, mud out (MIM). The gardeners of the valley said it first.',
            "Autre nom¤: Mud in, mud out (MIM). Les jardiniers de la vallée l'ont dit en premier.",
            ['doubt language']
        ],
        [
            'two short lines',
            'What we get is rain.\n\nText.\n\n## More\n\nThis is not for you.',
            'What we get is rain.\n\nTexte.\n\n## Plus\n\nThis is not for you.',
            ['doubt language', 'doubt language']
        ]
    ] as const) {
        test(name, () => {
            expect(levels(small(source, result))).toEqual([...expected])
        })
    }
})

describe('a real sentence of the source language is refused next to a name', () => {
    for (const [name, source, result] of [
        [
            'three short lines in one note',
            'What we get is rain.\n\n## One\n\nThis is not for you.\n\n## Two\n\nYou can do it now.',
            'What we get is rain.\n\n## Un\n\nThis is not for you.\n\n## Deux\n\nYou can do it now.'
        ],
        [
            'a sentence after a short name',
            'Other name: Mud in, mud out (MIM). The gardeners of the valley said it first.',
            'Autre nom¤: Mud in, mud out (MIM). The gardeners of the valley said it first.'
        ],
        [
            'a sentence with its dot after the word of a work',
            'I read this paper: The roots of the tree are in the clay and they drink all of it.',
            "J'ai lu cet article¤: The roots of the tree are in the clay and they drink all of it."
        ],
        [
            'two sentences after the word of a work',
            'I read this paper: The roots are in the clay. They drink what the rain gives to them',
            "J'ai lu cet article¤: The roots are in the clay. They drink what the rain gives to them"
        ],
        [
            'a sentence after a colon that names no work',
            'Remember this: The roots of the tree are in the clay and they drink all of it',
            'À retenir¤: The roots of the tree are in the clay and they drink all of it'
        ],
        [
            'a line with a title where nothing changed',
            `Explore the research paper: ${PAPER}`,
            `Explore the research paper: ${PAPER}`
        ],
        [
            'the words around a title in italic',
            'I have read *The bowl of rain* and it was the best of the year.',
            'I have read *The bowl of rain* and it was the best of the year.'
        ],
        [
            'the words around a link',
            'You can read [the plan](https://example.org/a) before you dig and it is free.',
            'You can read [le plan](https://example.org/a) before you dig and it is free.'
        ],
        [
            'a paragraph that is in italic as a whole',
            '*The roots of the tree are in the clay and they drink all of it each year.*',
            '*The roots of the tree are in the clay and they drink all of it each year.*'
        ],
        [
            'a paragraph that is in quotation marks as a whole',
            '"The roots of the tree are in the clay and they drink all of it each year."',
            '«¤The roots of the tree are in the clay and they drink all of it each year.¤»'
        ],
        [
            'two sentences in quotation marks after one word',
            'Remember "The roots are in the clay. They drink what the rain gives to them."',
            'Retenir «¤The roots are in the clay. They drink what the rain gives to them.¤»'
        ]
    ] as const) {
        test(name, () => {
            expect(refusedRules(small(source, result))).toContain('language')
        })
    }

    test('three short cards of a canvas', () => {
        const card = (id: string, text: string): object => ({
            id,
            type: 'text',
            text,
            x: 0,
            y: 0,
            width: 9,
            height: 9
        })
        const text = JSON.stringify({
            nodes: [
                card('a1', 'What we get is rain.'),
                card('b2', 'This is not for you.'),
                card('c3', 'You can do it now.')
            ],
            edges: []
        })
        expect(refusedRules({ ...DRAWING, source: text, result: text })).toContain('language')
    })
})

describe('the break that a real translation made', () => {
    test('links: the keyword of a list of link cards is translated', () => {
        const source = 'LINK:\n\n- [[Soil]]'
        expect(refusedRules(small(source, 'LIEN¤:\n\n- [[Soil]]'))).toContain('links')
        expect(lines(checkTranslation(small(source, source)))).toEqual([])
    })
})

describe('the two numbers of a value', () => {
    for (const [name, source, result] of [
        ['the hour of the afternoon', 'The shop opens at 3 PM.', 'La boutique ouvre à 15 h.'],
        [
            'a billion is no billion in French',
            'It has 2 billion users.',
            "Il a 2 billions d'utilisateurs."
        ],
        [
            'a version with a comma',
            'Install version 1.5 now.',
            'Installe la version 1,5 maintenant.'
        ],
        ['the thousands of a decimal', 'It weighs 1.234 kg.', 'Il pèse 1¤234 kg.'],
        ['two digits in another order', 'The room has 12 doors.', 'La pièce a 21 portes.'],
        ['a digit more', 'The room has 12 doors.', 'La pièce a 120 portes.'],
        ['a square', 'The room has 12 m².', 'La pièce fait 12 m³.']
    ] as const) {
        test(`refused: ${name}`, () => {
            expect(refusedRules(small(source, result))).toEqual(['numbers'])
        })
    }

    for (const [name, source, result] of [
        ['a number in words', 'You need 2 plants.', 'Il faut deux plantes.'],
        ['a number in digits', 'You need two plants.', 'Il faut 2 plantes.'],
        ['a version after a name', 'I use Ferro 3.5 today.', "J'utilise Ferro 3,5 aujourd'hui."]
    ] as const) {
        test(`a doubt: ${name}`, () => {
            const findings = checkTranslation(small(source, result))
            expect(findings.map(({ level, rule }) => `${level} ${rule}`)).toEqual(['doubt numbers'])
        })
    }
})

describe('a break of a canvas is refused', () => {
    for (const [name, rule, before, after] of [
        ['a node in another place', 'canvas', '"x": -120', '"x": -121'],
        ['the id of an edge', 'canvas', '"id": "e5b6"', '"id": "e5b7"'],
        ['the color of a node', 'canvas', '"color": "4"', '"color": "5"'],
        ['the file of a node', 'canvas', 'Garden/Soil.md', 'Jardin/Sol.md'],
        ['the address of a node', 'canvas', 'org/rain', 'org/pluie'],
        ['the side of an edge', 'canvas', '"fromSide": "right"', '"fromSide": "left"'],
        ['a translated type', 'canvas', '"type": "group"', '"type": "groupe"'],
        ['a translated name', 'canvas', '"label": "dépend de"', '"texte": "dépend de"'],
        ['a property that is new', 'canvas', '"color": "4"', '"color": "4",\n\t\t\t"z": 1'],
        ['another white space', 'canvas', '"x": -120', '"x":-120'],
        ['a broken JSON', 'canvas', '"x": -120,', '"x": -120'],
        ['a link target in a card', 'links', '[[Soil|le sol]]', '[[Sol]]'],
        ['a bold in a card', 'marks', '**premier**', 'premier'],
        ['a number in a card', 'numbers', 'Il faut 3 jours', 'Il faut 4 jours'],
        ['an item of a card', 'lists', "\\n- Demande de l'aide", ''],
        [
            'an empty card',
            'empty',
            'Creuse la cuvette avant le **premier** orage. Voir [[Soil|le sol]].',
            '\u00a0'
        ],
        [
            'a label in English',
            'language',
            'Ce que nous faisons au printemps',
            'What we do in the spring'
        ],
        ['an empty label', 'empty', 'dépend de', '']
    ] as const) {
        test(`${rule}: ${name}`, () => {
            const result = change(CANVAS_RESULT, before, after)
            expect(refusedRules({ ...DRAWING, result })).toContain(rule)
        })
    }

    test('canvas: two nodes in another order', () => {
        const canvas = JSON.parse(CANVAS_RESULT) as { nodes: unknown[] }
        const result = JSON.stringify(
            { ...canvas, nodes: canvas.nodes.toReversed() },
            undefined,
            '\t'
        )
        expect(refusedRules({ ...DRAWING, result })).toContain('canvas')
    })
})

describe('the rule of the quotes', () => {
    const own = ['> Water the trees in the morning.', '> Arrose les arbres le matin.'] as const
    const kept =
        '> Water the trees in the morning.\n\n> [!translation] Traduction\n> Arrose les arbres le matin.'

    test('the note type makes each quote a quote of another person', () => {
        expect(refusedRules(small(own[0], own[1]))).toEqual([])
        expect(refusedRules(small(own[0], own[1], { noteType: 'book-notes' }))).toContain('quote')
        expect(refusedRules(small(own[0], kept, { noteType: 'book-notes' }))).toEqual([])
        expect(refusedRules(small(own[0], kept))).toContain('quote')
    })

    for (const [name, line] of [
        ['a quotation mark at its start', '> "Water the trees in the morning."'],
        ['a wikilink alone', '> Water the trees in the morning.\n> [[Orla Vance]]'],
        [
            'a wikilink with a name',
            '> Water the trees in the morning.\n> [[Orla Vance|Orla]] Vance'
        ],
        ['an author after a dash', '> Water the trees in the morning. — Orla Vance'],
        ['a last line with a dash', '> Water the trees in the morning.\n> -- Orla'],
        [
            'a link to a social site',
            '> Water the trees in the morning. [May 2](https://x.com/orla/status/12)'
        ]
    ] as const) {
        test(`${name} says that the quote is of another person`, () => {
            const good = `${line}\n\n> [!translation] Traduction\n> Arrose les arbres le matin.`
            expect(refusedRules(small(line, good))).toEqual([])
            expect(refusedRules(small(line, line))).toContain('quote')
            expect(
                refusedRules(
                    small(
                        line,
                        line.replace('Water the trees in the morning', 'Arrose les arbres le matin')
                    )
                )
            ).toContain('quote')
        })
    }

    test('a quote with no words, or in the language of the translation, has no translation', () => {
        const type = { noteType: 'quotes' }
        expect(checkTranslation(small('> ...', '> ...', type))).toEqual([])
        const french = '> La pluie ne demande jamais pardon à la terre.'
        expect(checkTranslation(small(french, french, type))).toEqual([])
        expect(
            refusedRules(
                small(french, `${french}\n\n> [!translation] Traduction\n> La pluie.`, type)
            )
        ).toContain('quote')
    })

    test('an item in quotation marks is a quote only under a heading that names quotes', () => {
        const item = '- "The trees drink in the morning." (Orla Vance)'
        const inPlace = '- «¤Les arbres boivent le matin.¤» (Orla Vance)'
        const kept = `${item}\n  > [!translation] Traduction\n  > «¤Les arbres boivent le matin.¤»`
        for (const [heading, title, good, bad] of [
            ['## Quotes of the week', '## Citations de la semaine', kept, inPlace],
            ['## What to ask', '## Que demander', inPlace, kept]
        ] as const) {
            expect(
                lines(checkTranslation(small(`${heading}\n\n${item}`, `${title}\n\n${good}`)))
            ).toEqual([])
            expect(refusedRules(small(`${heading}\n\n${item}`, `${title}\n\n${bad}`))).toContain(
                'quote'
            )
        }
    })

    test('a quote in a callout has its translation in the callout', () => {
        const source = '> [!note] Rain\n> > "The rain never asks."\n>\n> That is all.'
        const good =
            '> [!note] Pluie\n> > "The rain never asks."\n>\n> > [!translation] Traduction\n> > «¤La pluie ne demande jamais.¤»\n>\n> C\'est tout.'
        expect(lines(checkTranslation(small(source, good)))).toEqual([])
    })

    test('a callout of the type translation in the source is refused', () => {
        const text = '> [!translation] Hello\n> Text'
        expect(refusedRules(small(text, text))).toContain('quote')
    })
})

describe('what a good translation can do is not refused', () => {
    for (const [name, source, result] of [
        [
            'two links in another order',
            'The [[Soil|soil]] feeds the [[Iris|iris]].',
            "L'[[Iris|iris]] est nourri par le [[Soil|sol]]."
        ],
        [
            'two parts of code in another order',
            'Run `dig` after `plan` each time.',
            'Après `plan`, lance `dig` à chaque fois.'
        ],
        [
            'a bold and an italic in another order',
            'A **dry** and *warm* day is best.',
            'Le mieux est un jour *chaud* et **sec**.'
        ],
        [
            'two HTML elements in another order',
            'Press <kbd>S</kbd> with <b>care</b> now.',
            'Avec <b>soin</b>, appuie sur <kbd>S</kbd>.'
        ],
        ['a link that gets a text', 'Read [[Soil]] first.', "Lis d'abord [[Soil|le sol]]."],
        [
            'a link that gets a text with a number of its target',
            'Read [[The 3 rules]] first.',
            "Lis d'abord [[The 3 rules|les 3 règles]]."
        ],
        [
            'a link that gets a text without the number of its target',
            'Read [[2026-03-04 Meeting]] first.',
            "Lis d'abord [[2026-03-04 Meeting|la réunion]]."
        ],
        [
            'the text of an embed of an image',
            'See ![[a.png|The garden in May|300]] and ![[b.png|A tree]] here.',
            'Voir ![[a.png|Le jardin en mai|300]] et ![[b.png|Un arbre]] ici.'
        ],
        [
            'the title of a page in a link card on many lines',
            '[\n\nHow the garden helped us to define the limits of the house\n\nA text.\n\n](https://example.org/a)',
            '[\n\nHow the garden helped us to define the limits of the house\n\nUn texte.\n\n](https://example.org/a)'
        ],
        ['a name for a machine', 'my-garden-and-how-it-works', 'my-garden-and-how-it-works'],
        ['a name', '## Obsidian', '## Obsidian'],
        ['a word of both languages', '## Configuration', '## Configuration'],
        ['a title that the author keeps in English', '## Related', '## Related'],
        ['a list of names', '- Obsidian, Ghost and Notion', '- Obsidian, Ghost et Notion'],
        [
            'the title of a work in a sentence',
            'I love *The Lord of the Rings* and its maps.',
            "J'adore *The Lord of the Rings* et ses cartes."
        ],
        [
            'a list with the titles of works',
            '- The Lord of the Rings\n- The Name of the Wind',
            '- The Lord of the Rings\n- The Name of the Wind'
        ],
        [
            'an article by its title in a link',
            '- [How to build a garden that you will love](https://example.org/a)',
            '- [How to build a garden that you will love](https://example.org/a)'
        ],
        ['thousands with a point', 'It has 1,234 doors.', 'Elle a 1.234 portes.'],
        [
            'thousands with a small space',
            'It has 12,345,678 doors.',
            'Elle a 12\u202f345\u202f678 portes.'
        ],
        ['a number that stays as it is', 'It weighs 1,234.5 kg.', 'Il pèse 1,234.5 kg.'],
        ['an ordinal', 'The 1st and the 2nd day.', 'Le 1er et le 2e jour.'],
        ['a decade', 'Music of the 1990s.', 'La musique des années 1990.'],
        ['a short decade', 'Music of the 1990s.', 'La musique des années 90.'],
        ['a century', 'A house of the 19th century.', 'Une maison du XIXe siècle.'],
        ['a range', 'Wait 3-5 days.', 'Attends 3 à 5 jours.'],
        ['a date in words', 'On January 2, 2024 it rained.', 'Le 2 janvier 2024, il a plu.'],
        ['a date in digits', 'It rained on 2024-01-02.', 'Il a plu le 2 janvier 2024.'],
        ['an American date', 'It rained on 01/31/2024.', 'Il a plu le 31/01/2024.'],
        ['an hour', 'It rained at 9:05.', 'Il a plu à 9¤h¤05.'],
        [
            'a size word',
            'It has 10k users and $1.5M.',
            'Il a 10¤000 utilisateurs et 1,5 million de dollars.'
        ],
        ['a billion', 'It has 2 billion users.', "Il a 2 milliards d'utilisateurs."],
        ['all day, all week', 'It is open 24/7.', "C'est ouvert 24¤h/24 et 7¤j/7."],
        ['a percent in words', 'It lost 20% of its water.', 'Il a perdu 20 pour cent de son eau.'],
        ['a list of numbers', 'Read the parts 1,2,3 now.', 'Lis les parties 1, 2, 3 maintenant.'],
        ['an item with nothing', '- One\n-\n- Two', '- Un\n-\n- Deux'],
        ['a section with nothing', '## One\n\n## Two\n\nText.', '## Un\n\n## Deux\n\nTexte.'],
        [
            'two headings with one text',
            '## Notes\n\nOne.\n\n## Notes\n\nTwo.',
            '## Notes\n\nUn.\n\n## Notes\n\nDeux.'
        ],
        [
            'a link card on many lines',
            '[\nThe garden\n\nHow it works\n\n](https://example.org/a)[\n\nNext](https://example.org/b)',
            '[\nLe jardin\n\nComment ça marche\n\n](https://example.org/a)[\n\nSuite](https://example.org/b)'
        ],
        [
            'an image in a link',
            '[![](a.png)](https://example.org/b)',
            '[![](a.png)](https://example.org/b)'
        ],
        [
            'a table with a link that the parser cuts',
            '| a [[Soil|soil]] | b |\n| --- | --- |\n| one | two |',
            '| un [[Soil|sol]] | b |\n| --- | --- |\n| un | deux |'
        ],
        [
            'a link in a table that gets a text',
            '| Plant | Link |\n| --- | --- |\n| one | [[Iris]] |',
            "| Plante | Lien |\n| --- | --- |\n| une | [[Iris\\|l'iris]] |"
        ],
        [
            'a list with tabs and code',
            '- one\n\t- two\n\n\t\t```js\n\t\tdig(1)\n\t\t```',
            '- un\n\t- deux\n\n\t\t```js\n\t\tdig(1)\n\t\t```'
        ],
        [
            'a code block that never closes',
            'Look at this:\n\n```\nthe code is here\n\nand here',
            'Regarde¤:\n\n```\nthe code is here\n\nand here'
        ],
        [
            'a query and a widget',
            '```dataview\nLIST\n```\n\n```meta-bind-button\nlabel: Go\n```\n\nDone `= this.a`.',
            '```dataview\nLIST\n```\n\n```meta-bind-button\nlabel: Go\n```\n\nFini `= this.a`.'
        ],
        [
            'French words that English has too',
            'Her son sent a note on the plus side.',
            'Son fils a mis une note sur le côté plus.'
        ],
        [
            'a language with no name',
            'The motto says: carpe diem quam minimum credula postero.',
            'La devise dit¤: carpe diem quam minimum credula postero.'
        ]
    ] as const) {
        test(name, () => {
            expect(lines(checkTranslation(small(source, result)))).toEqual([])
        })
    }

    test('a title that is added when the source has none', () => {
        const source = '---\ntags: []\n---\nText of the garden.\n'
        const result = '---\ntags: []\ntitle: Le jardin\nlanguage: fr\n---\nTexte du jardin.\n'
        expect(lines(checkTranslation({ ...ARTICLE, source, result }))).toEqual([])
        expect(
            refusedRules({ ...ARTICLE, source, result: result.replace('title: Le jardin\n', '') })
        ).toEqual(['properties'])
    })

    test('a note with no properties gets the two of a translation', () => {
        const source = 'Text of the garden.\n'
        const result = '---\ntitle: Le jardin\nlanguage: fr\n---\nTexte du jardin.\n'
        expect(lines(checkTranslation({ ...ARTICLE, source, result }))).toEqual([])
    })

    test('a language that the source has changes in its place', () => {
        const source = '---\nlanguage: "en"\ntitle: The garden\n---\nText.\n'
        const result = '---\nlanguage: fr\ntitle: Le jardin\n---\nTexte.\n'
        expect(lines(checkTranslation({ ...ARTICLE, source, result }))).toEqual([])
    })

    test('the name of a film stays in its language', () => {
        const title = 'The Man Who Knew What He Wanted to Be'
        const input = small(`# ${title}\n\nText.`, `# ${title}\n\nTexte.`, { noteType: 'movies' })
        expect(lines(checkTranslation(input))).toEqual([])
    })
})
