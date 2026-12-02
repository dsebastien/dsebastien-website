//! The configuration of the publishing tool. It lives in one file of the
//! content store (GATE-04 of the spec). The TypeScript twin is
//! `apps/plugin/src/publishing/configuration.ts`.

use serde_json::Value;

use crate::json::parse_json;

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
}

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
        refuse_near_keys(object.keys().map(String::as_str))?;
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
    Ok(Configuration {
        deny_list,
        noindex_folders,
        fingerprint_ignored_properties,
        ignored_paths,
    })
}

/// The keys that the tool reads (rule 8 of the configuration).
const KNOWN_KEYS: [&str; 4] = [
    "denyList",
    "fingerprintIgnoredProperties",
    "ignoredPaths",
    "noindexFolders",
];

/// The fold of a key: small ASCII letters, no `_` and no `-`, and one `s` at
/// its end left out.
fn fold_of_key(key: &str) -> String {
    let folded: String = key
        .chars()
        .filter(|character| !matches!(character, '_' | '-'))
        .map(|character| character.to_ascii_lowercase())
        .collect();
    folded
        .strip_suffix('s')
        .map_or_else(|| folded.clone(), str::to_owned)
}

/// True when the two texts of ASCII are one edit apart or less
/// (Levenshtein).
fn within_one_edit(one: &str, two: &str) -> bool {
    let (one, two) = (one.as_bytes(), two.as_bytes());
    if one.len().abs_diff(two.len()) > 1 {
        return false;
    }
    let mut row: Vec<usize> = (0..=two.len()).collect();
    for (at, left) in one.iter().enumerate() {
        let mut next = vec![at + 1];
        for (to, right) in two.iter().enumerate() {
            let cost = usize::from(left != right);
            next.push((row[to + 1] + 1).min(next[to] + 1).min(row[to] + cost));
        }
        row = next;
    }
    row[two.len()] <= 1
}

/// `Err` on a key that is close to a key of the tool but is not it, or that
/// holds a character outside U+0020 to U+007E (rule 8 of the configuration):
/// a guard under a near name would read as no list. Every other key is kept.
fn refuse_near_keys<'a>(keys: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let mut keys: Vec<&str> = keys.collect();
    keys.sort_unstable();
    for key in keys {
        if KNOWN_KEYS.contains(&key) {
            continue;
        }
        if !key.chars().all(|character| matches!(character, ' '..='~')) {
            return Err(format!(
                "{CONFIGURATION_FILE}: a key holds a character outside U+0020 to U+007E, which no key of the configuration has"
            ));
        }
        if let Some(near) = KNOWN_KEYS
            .iter()
            .find(|known| within_one_edit(&fold_of_key(key), &fold_of_key(known)))
        {
            return Err(format!(
                "{CONFIGURATION_FILE}: the key \"{key}\" is not a key of the configuration, but it is close to \"{near}\": a guard under another name guards nothing. Write \"{near}\", or give the key a name that is not close to a key of the tool"
            ));
        }
    }
    Ok(())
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
    use super::parse_configuration;
    use serde_json::Value;

    /// The cases that the TypeScript implementation reads too
    /// (`apps/plugin/src/publishing/configuration.spec.ts`).
    const CASES: &str = include_str!("../../fixtures/canonical/configuration.json");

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
        }
    }
}
