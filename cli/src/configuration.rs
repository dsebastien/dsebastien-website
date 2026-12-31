//! The configuration of the publishing tool. It lives in one file of the
//! content store (GATE-04 of the spec). The TypeScript twin is
//! `apps/plugin/src/publishing/configuration.ts`.

use serde_json::Value;

use unicode_normalization::UnicodeNormalization;

use crate::glob::is_name_pattern;
use crate::json::parse_json;
use crate::names::folded_form;
use crate::note_types::is_canonical_name;

/// The path of the configuration in the content store.
pub const CONFIGURATION_FILE: &str = "configuration.json";

#[derive(Clone, Debug)]
pub struct Configuration {
    /// The vault folders whose notes can never be published.
    pub deny_list: Vec<String>,
    /// The optional list `noindexFolders` of the site build (R103): the
    /// program only checks it, and the seal names a change of it (R104).
    pub noindex_folders: Vec<String>,
    /// The properties that the fingerprint of a note leaves out (R108), each
    /// one time, in the order of the code points. No key: `created` and
    /// `updated`.
    pub fingerprint_ignored_properties: Vec<String>,
    /// The list of ignored vault paths (R129): the guard of a canvas, which
    /// has no properties. Each entry ends in `.canvas`, one time, in the
    /// order of the file. No key: an empty list.
    pub ignored_paths: Vec<String>,
    /// The home topics (R153): the tags that the home page shows as its
    /// topics, in their order. The site build applies them; the program only
    /// checks them. No key: an empty list, and the home page keeps its
    /// automatic topics.
    pub home_topics: Vec<String>,
    /// The name patterns (R175): globs on the name of a note or of a canvas,
    /// without its folder and its `.md` (`.canvas`). A file whose name one of
    /// them matches is never published. No key: an empty list.
    pub name_patterns: Vec<String>,
    /// The note types that are never published (R176): canonical names of
    /// the Starter Kit, each one time, in the order of the file. A note of
    /// such a type is under a guard, as a note of the deny list is. No key:
    /// an empty list, and no question about the types of the new notes.
    pub excluded_note_types: Vec<String>,
    /// The private properties (R218, issue 6): the properties that no output
    /// of the site shows, in the order of the file. The site build applies
    /// them; the program only checks them, and the seal names a change of them.
    /// No key: `DEFAULT_PRIVATE_PROPERTIES`. An empty list is a choice of the
    /// author: nothing is hidden.
    pub private_properties: Vec<String>,
}

/// The private properties when the configuration names none (R217): never an
/// empty list.
pub const DEFAULT_PRIVATE_PROPERTIES: [&str; 2] = ["lent_to", "pledged_via"];

/// The properties that a page needs (R218): its title, its description, its
/// dates, its language, its tags, its other names, its original on the main
/// site and its noindex, and the properties that steer the publishing tool.
/// They can never be private. Each is in its folded form.
const NEEDED_PROPERTIES: [&str; 13] = [
    "aliases",
    "created",
    "description",
    "language",
    "public_ghost_blog_news_ignore",
    "public_ghost_blog_news_url",
    "public_note",
    "publish_ignore",
    "publish_noindex",
    "tags",
    "title",
    "updated",
    "url",
];

/// The properties that the fingerprint of a note leaves out when the
/// configuration names none (R108).
pub const DEFAULT_FINGERPRINT_IGNORED_PROPERTIES: [&str; 2] = ["created", "updated"];

impl Default for Configuration {
    /// The configuration of a content store without the file: an empty deny
    /// list, and the default properties of the fingerprint.
    fn default() -> Self {
        Self {
            deny_list: Vec::new(),
            noindex_folders: Vec::new(),
            fingerprint_ignored_properties: DEFAULT_FINGERPRINT_IGNORED_PROPERTIES
                .map(str::to_owned)
                .to_vec(),
            ignored_paths: Vec::new(),
            home_topics: Vec::new(),
            name_patterns: Vec::new(),
            excluded_note_types: Vec::new(),
            private_properties: DEFAULT_PRIVATE_PROPERTIES.map(str::to_owned).to_vec(),
        }
    }
}

/// True when the text is a path inside a vault: relative, with `/`, and with
/// no part that leaves a folder.
pub fn is_vault_path(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// Reads the configuration from the text of its file. A content store without
/// the file has an empty deny list. The list `noindexFolders` is optional.
///
/// The text is read as a JSON value and checked by hand, as the TypeScript
/// twin does, so that both accept and refuse the same texts.
///
/// # Errors
///
/// The text is not a valid configuration: a wrong deny list must never be
/// read as an empty one.
pub fn parse_configuration(text: Option<&str>) -> Result<Configuration, String> {
    let Some(text) = text else {
        return Ok(Configuration::default());
    };
    let value = parse_json(text).map_err(|_| format!("{CONFIGURATION_FILE} is not JSON"))?;
    let object = value.as_object();
    if let Some(object) = object {
        refuse_unknown_keys(object.keys().map(String::as_str))?;
    }
    let deny_list = folders_of(
        object.and_then(|object| object.get("denyList")),
        "deny list",
    )?;
    // An optional list (R103), but a wrong one is never read as an empty one.
    // The site build applies it; the program only checks it.
    let noindex_folders = match object.and_then(|object| object.get("noindexFolders")) {
        Some(noindex_folders) => folders_of(Some(noindex_folders), "noindex folders")?,
        None => Vec::new(),
    };
    // An optional list (R108): the same on every device, as it lives in the
    // content store.
    let fingerprint_ignored_properties =
        match object.and_then(|object| object.get("fingerprintIgnoredProperties")) {
            Some(names) => property_names_of(names)?,
            None => Configuration::default().fingerprint_ignored_properties,
        };
    // An optional list (R129), read to fail closed: a wrong one stops every
    // run.
    let ignored_paths = match object.and_then(|object| object.get("ignoredPaths")) {
        Some(list) => canvases_of(list)?,
        None => Vec::new(),
    };
    // An optional list (R153), but a wrong one is never read as an empty one.
    let home_topics = match object.and_then(|object| object.get("homeTopics")) {
        Some(list) => home_topics_of(list)?,
        None => Vec::new(),
    };
    // An optional list (R175), read to fail closed: a wrong one stops every
    // run.
    let name_patterns = match object.and_then(|object| object.get("namePatterns")) {
        Some(list) => name_patterns_of(list)?,
        None => Vec::new(),
    };
    // An optional list (R176), read to fail closed: a wrong one stops every
    // run.
    let excluded_note_types = match object.and_then(|object| object.get("excludedNoteTypes")) {
        Some(list) => note_type_names_of(list, "excluded note types")?,
        None => Vec::new(),
    };
    // An optional list of the content of other people (R179), but a wrong one
    // is never read as an empty one. The site build applies it and the
    // program keeps nothing of it: it only checks it.
    if let Some(list) = object.and_then(|object| object.get("thirdPartyNoteTypes")) {
        note_type_names_of(list, "third-party note types")?;
    }
    // The same for the note types of the text of the author that he does not
    // license (R182): checked, and kept by the site build only.
    if let Some(list) = object.and_then(|object| object.get("allRightsReservedNoteTypes")) {
        note_type_names_of(list, "all-rights-reserved note types")?;
    }
    // An optional list (R218): no key is the start value, and a wrong list is
    // never read as an empty one, which would hide nothing.
    let private_properties = match object.and_then(|object| object.get("privateProperties")) {
        Some(list) => private_properties_of(list)?,
        None => Configuration::default().private_properties,
    };
    Ok(Configuration {
        deny_list,
        noindex_folders,
        fingerprint_ignored_properties,
        ignored_paths,
        home_topics,
        name_patterns,
        excluded_note_types,
        private_properties,
    })
}

/// The keys that the tool reads (rule 8 of the configuration).
const KNOWN_KEYS: [&str; 10] = [
    "allRightsReservedNoteTypes",
    "denyList",
    "excludedNoteTypes",
    "fingerprintIgnoredProperties",
    "homeTopics",
    "ignoredPaths",
    "namePatterns",
    "noindexFolders",
    "privateProperties",
    "thirdPartyNoteTypes",
];

/// How to write the name of a private property.
const PROPERTY_FORM: &str = "Write the name as the note does, with no space and no colon at its start or end, such as \"lent_to\"";

/// True when the text is the name of a property, for the private properties
/// (R218): not empty, no space of any kind (the property `White_Space`), no
/// colon and no character that does not show at an end, no control character
/// (`Cc`) and no space of no width anywhere. A colon or such a character at an
/// end is the mistake of a copied line: the property has no such name, so the
/// entry would hide nothing. Inside a name a joiner can be a part of an emoji,
/// and U+FE0F can end one.
pub fn is_property_name(text: &str) -> bool {
    let never_at_an_end = |letter: char| {
        letter == ':'
            || letter.is_whitespace()
            || matches!(
                letter,
                '\u{ad}'
                    | '\u{61c}'
                    | '\u{180e}'
                    | '\u{200b}'..='\u{200f}'
                    | '\u{202a}'..='\u{202e}'
                    | '\u{2060}'..='\u{206f}'
                    | '\u{feff}'
            )
    };
    !text.is_empty()
        && !text.starts_with(never_at_an_end)
        && !text.ends_with(never_at_an_end)
        && !text.chars().any(|letter| {
            letter.is_control() || matches!(letter, '\u{200b}' | '\u{2060}' | '\u{feff}')
        })
}

/// The names of the list `privateProperties`, in their order, or an error
/// (rule 14 of the configuration): each entry, in its order, must be the name
/// of a property and no property that a page needs, and the list names one
/// property one time, in any letter case and Unicode form.
fn private_properties_of(list: &Value) -> Result<Vec<String>, String> {
    let not_a_list =
        || format!("{CONFIGURATION_FILE}: the private properties must be a list of property names");
    let mut names = Vec::new();
    for entry in list.as_array().ok_or_else(not_a_list)? {
        names.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    let mut seen = std::collections::BTreeSet::new();
    for name in &names {
        if !is_property_name(name) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the private properties entry \"{name}\" is not a property name. {PROPERTY_FORM}"
            ));
        }
        let folded = folded_form(name);
        if NEEDED_PROPERTIES.contains(&folded.as_str()) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the site needs the property \"{name}\", so it cannot be hidden"
            ));
        }
        if !seen.insert(folded) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the private properties name \"{name}\" two times"
            ));
        }
    }
    Ok(names)
}

/// How to write a name pattern.
pub const PATTERN_FORM: &str = "Write a pattern for the name of a note, such as \"Draft *\"";

/// How to write a tag of the home topics.
pub const TAG_FORM: &str =
    "Write a tag as the vault writes it, without \"#\", such as \"garden/compost\"";

/// True when the text is a tag as the vault writes it, for the home topics
/// (R153): no `#`, no space of any kind (the property `White_Space`) and no
/// control character (`Cc`), with levels split by `/`, none of them empty. A
/// tag that no published note has is no error: the home page leaves it out.
pub fn is_topic_tag(text: &str) -> bool {
    !text
        .chars()
        .any(|letter| letter == '#' || letter.is_whitespace() || letter.is_control())
        && text.split('/').all(|level| !level.is_empty())
}

/// The tags of the list `homeTopics`, in their order, or an error (rule 9 of
/// the configuration): each entry, in its order, must be a tag, and the list
/// names one tag one time, in any letter case and Unicode form (one tag, one
/// tag page).
fn home_topics_of(list: &Value) -> Result<Vec<String>, String> {
    let not_a_list = || format!("{CONFIGURATION_FILE}: the home topics must be a list of tags");
    let mut tags = Vec::new();
    for entry in list.as_array().ok_or_else(not_a_list)? {
        tags.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    let mut seen = std::collections::BTreeSet::new();
    for tag in &tags {
        if !is_topic_tag(tag) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the home topics entry \"{tag}\" is not a tag. {TAG_FORM}"
            ));
        }
        if !seen.insert(folded_form(tag)) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the home topics name \"{tag}\" two times"
            ));
        }
    }
    Ok(tags)
}

/// The patterns of the list `namePatterns`, in their order, or an error (rule
/// 10 of the configuration): each entry, in its order, must be a text that is
/// not empty and has no `/`, and the list names one pattern one time, in the
/// composed Unicode form. The letter case counts: two patterns of another
/// case are two patterns.
fn name_patterns_of(list: &Value) -> Result<Vec<String>, String> {
    let not_a_list =
        || format!("{CONFIGURATION_FILE}: the name patterns must be a list of patterns");
    let mut patterns = Vec::new();
    for entry in list.as_array().ok_or_else(not_a_list)? {
        patterns.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    let mut seen = std::collections::BTreeSet::new();
    for pattern in &patterns {
        if pattern.is_empty() {
            return Err(format!(
                "{CONFIGURATION_FILE}: a name pattern is empty. {PATTERN_FORM}"
            ));
        }
        if !is_name_pattern(pattern) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the name pattern \"{pattern}\" has a \"/\", but a pattern reads the name alone, with no folder. Write a pattern such as \"Draft *\""
            ));
        }
        if !seen.insert(pattern.nfc().collect::<String>()) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the name patterns name \"{pattern}\" two times"
            ));
        }
    }
    Ok(patterns)
}

/// How to write the name of a note type.
pub const NOTE_TYPE_FORM: &str =
    "Write a name as the Starter Kit writes it, such as \"permanent-notes\"";

/// The names of the list `excludedNoteTypes` or `thirdPartyNoteTypes`, in
/// their order, or an error (rules 11 and 12 of the configuration): each entry
/// must be a canonical name of a note type, and the list names one type one
/// time. A type that the Starter Kit no longer knows is no error: it guards
/// nothing. `label` is how the messages call the list.
fn note_type_names_of(list: &Value, label: &str) -> Result<Vec<String>, String> {
    let not_a_list =
        || format!("{CONFIGURATION_FILE}: the {label} must be a list of note type names");
    let mut names = Vec::new();
    for entry in list.as_array().ok_or_else(not_a_list)? {
        names.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    let mut seen = std::collections::BTreeSet::new();
    for name in &names {
        if !is_canonical_name(name) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the {label} entry \"{name}\" is not a note type name. {NOTE_TYPE_FORM}"
            ));
        }
        if !seen.insert(name.as_str()) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the {label} name \"{name}\" two times"
            ));
        }
    }
    Ok(names)
}

/// `Err` on a key at the top of the file that the tool does not know (rule 8
/// of the configuration): the file of the guards, so such a key can be a
/// guard that this version would not apply, such as a near name of
/// `ignoredPaths`. The first such key in the order of the code points gives
/// the message.
fn refuse_unknown_keys<'a>(keys: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let unknown = keys.filter(|key| !KNOWN_KEYS.contains(key)).min();
    match unknown {
        Some(key) => Err(format!(
            "{CONFIGURATION_FILE}: the key \"{key}\" is not a key of this version of the tool, and a key that the tool does not know can be a guard that it would not apply. Correct the key, or update the tool"
        )),
        None => Ok(()),
    }
}

/// The canvases of the list `ignoredPaths`, or an error (rule 6 of the
/// configuration): each entry, in its order, must be a vault path, end in
/// `.canvas` and be on the list one time.
fn canvases_of(list: &Value) -> Result<Vec<String>, String> {
    let not_a_list =
        || format!("{CONFIGURATION_FILE}: the ignored paths must be a list of canvases");
    let mut paths = Vec::new();
    for entry in list.as_array().ok_or_else(not_a_list)? {
        paths.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    let mut seen = std::collections::BTreeSet::new();
    for path in &paths {
        if !is_vault_path(path) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the ignored paths entry \"{path}\" is not a vault path. Write a canvas as \"Folder/Board.canvas\""
            ));
        }
        // A note has its own guard; any other entry would guard nothing.
        if !path.ends_with(".canvas") {
            return Err(format!(
                "{CONFIGURATION_FILE}: the ignored paths entry \"{path}\" is not a canvas: its name does not end in .canvas. A note is guarded by its publish_ignore property"
            ));
        }
        if !seen.insert(path.as_str()) {
            return Err(format!(
                "{CONFIGURATION_FILE}: the ignored paths name \"{path}\" two times"
            ));
        }
    }
    Ok(paths)
}

/// The names of the list `fingerprintIgnoredProperties`, in the small ASCII
/// letters, each one time and in the order of the code points, or an error.
fn property_names_of(list: &Value) -> Result<Vec<String>, String> {
    let wrong = || {
        format!(
            "{CONFIGURATION_FILE}: the fingerprint ignored properties must be a list of property names"
        )
    };
    let mut names = std::collections::BTreeSet::new();
    for name in list.as_array().ok_or_else(wrong)? {
        let name = name
            .as_str()
            .filter(|name| !name.is_empty())
            .ok_or_else(wrong)?;
        // Obsidian reads a name in any case: the small ASCII letters, as the
        // removal compares them.
        names.insert(name.to_ascii_lowercase());
    }
    Ok(names.into_iter().collect())
}

/// The folders of a list of the configuration, or an error that names the list.
fn folders_of(list: Option<&Value>, name: &str) -> Result<Vec<String>, String> {
    let not_a_list = || format!("{CONFIGURATION_FILE}: the {name} must be a list of folders");
    let entries = list.and_then(Value::as_array).ok_or_else(not_a_list)?;
    let mut folders = Vec::new();
    for entry in entries {
        folders.push(entry.as_str().ok_or_else(not_a_list)?.to_owned());
    }
    // An entry in another form would match no note: the guard would be open,
    // or the notes of a noindex folder would stay in the index.
    if let Some(wrong) = folders.iter().find(|folder| !is_vault_path(folder)) {
        return Err(format!(
            "{CONFIGURATION_FILE}: the {name} entry \"{wrong}\" is not a vault path. Write a folder as \"Folder/Sub folder\""
        ));
    }
    Ok(folders)
}

#[cfg(test)]
mod tests {
    use super::{is_property_name, parse_configuration};
    use serde_json::Value;

    /// The cases that the TypeScript implementation reads too
    /// (`apps/plugin/src/publishing/configuration.spec.ts`).
    const CASES: &str = include_str!("../../fixtures/canonical/configuration.json");

    /// The same list as in `configuration.spec.ts`: such an entry looks right
    /// and hides nothing.
    #[test]
    fn a_character_that_does_not_show_is_refused_at_both_ends_of_a_property_name() {
        for (first, last) in [
            ('\u{ad}', '\u{ad}'),
            ('\u{61c}', '\u{61c}'),
            ('\u{180e}', '\u{180e}'),
            ('\u{200b}', '\u{200f}'),
            ('\u{202a}', '\u{202e}'),
            ('\u{2060}', '\u{206f}'),
            ('\u{feff}', '\u{feff}'),
        ] {
            for letter in first..=last {
                assert!(!is_property_name(&format!("lent_to{letter}")), "{letter:?}");
                assert!(!is_property_name(&format!("{letter}lent_to")), "{letter:?}");
            }
        }
    }

    #[test]
    fn reads_and_refuses_the_texts_of_the_shared_cases() {
        let cases: Value = serde_json::from_str(CASES).expect("the cases file is JSON");
        let cases = cases["cases"]
            .as_array()
            .expect("the cases file has the list");
        assert!(cases.len() > 10);
        for case in cases {
            let read = parse_configuration(case["text"].as_str());
            if let Some(error) = case["error"].as_str() {
                assert_eq!(read.err().as_deref(), Some(error), "{}", case["name"]);
                continue;
            }
            let configuration = read.unwrap_or_else(|error| panic!("{error}"));
            let expected: Vec<String> = case["denyList"]
                .as_array()
                .expect("a valid case has its deny list")
                .iter()
                .map(|folder| folder.as_str().expect("a folder").to_owned())
                .collect();
            assert_eq!(configuration.deny_list, expected, "{}", case["name"]);
            // No key: the default list (R108).
            let ignored: Vec<String> = case["fingerprintIgnoredProperties"].as_array().map_or_else(
                || vec!["created".to_owned(), "updated".to_owned()],
                |names| {
                    names
                        .iter()
                        .map(|name| name.as_str().expect("a property name").to_owned())
                        .collect()
                },
            );
            assert_eq!(
                configuration.fingerprint_ignored_properties, ignored,
                "{}",
                case["name"]
            );
            // No key: an empty list (R129).
            let paths: Vec<String> =
                case["ignoredPaths"]
                    .as_array()
                    .map_or_else(Vec::new, |paths| {
                        paths
                            .iter()
                            .map(|path| path.as_str().expect("an ignored path").to_owned())
                            .collect()
                    });
            assert_eq!(configuration.ignored_paths, paths, "{}", case["name"]);
            // No key: an empty list, and the home page keeps its automatic
            // topics (R153).
            let topics: Vec<String> = case["homeTopics"].as_array().map_or_else(Vec::new, |tags| {
                tags.iter()
                    .map(|tag| tag.as_str().expect("a tag").to_owned())
                    .collect()
            });
            assert_eq!(configuration.home_topics, topics, "{}", case["name"]);
            // No key: an empty list (R175).
            let patterns: Vec<String> =
                case["namePatterns"]
                    .as_array()
                    .map_or_else(Vec::new, |list| {
                        list.iter()
                            .map(|pattern| pattern.as_str().expect("a pattern").to_owned())
                            .collect()
                    });
            assert_eq!(configuration.name_patterns, patterns, "{}", case["name"]);
            // No key: an empty list, and no question about the new notes
            // (R176).
            let excluded: Vec<String> =
                case["excludedNoteTypes"]
                    .as_array()
                    .map_or_else(Vec::new, |names| {
                        names
                            .iter()
                            .map(|name| name.as_str().expect("a note type name").to_owned())
                            .collect()
                    });
            assert_eq!(
                configuration.excluded_note_types, excluded,
                "{}",
                case["name"]
            );
            // No key: the start value, never an empty list (R218).
            let private: Vec<String> = case["privateProperties"].as_array().map_or_else(
                || vec!["lent_to".to_owned(), "pledged_via".to_owned()],
                |names| {
                    names
                        .iter()
                        .map(|name| name.as_str().expect("a property name").to_owned())
                        .collect()
                },
            );
            assert_eq!(
                configuration.private_properties, private,
                "{}",
                case["name"]
            );
        }
    }
}
