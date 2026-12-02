//! A canvas of the vault (R129, issue 161): a file in the form of JSON Canvas
//! 1.0 that the author selects as a note. Only its cleaned canvas leaves the
//! vault. The rules are the section "Canvases" of
//! `documentation/Canonical Form.md`. The TypeScript twin is
//! `apps/plugin/src/publishing/canvas.ts`; the shared cases are
//! `fixtures/canonical/canvas.json`. Change both in the same commit.

use std::collections::{BTreeSet, HashSet};

use serde_json::{Map, Value};

use crate::canonical::to_canonical_json;
use crate::json::parse_json;
use crate::links::{LinkIndex, NoteLink, Targets, is_canvas, link_paths_of, resolve_links};
use crate::manifest::NOTES_FOLDER;
use crate::small_letters::small_letters;

/// The version of the cleaning step of a canvas, apart from the version of a note.
pub const CANVAS_CLEANING_VERSION: u64 = 1;

/// The folder of the cleaned canvases in the content store.
pub const CANVASES_FOLDER: &str = "canvases";

/// The `type` of a withheld card: JSON Canvas has no such kind.
pub const WITHHELD: &str = "withheld";

/// True when the vault path is a canvas of the scan: its name ends in
/// `.canvas`, in small letters.
pub fn is_canvas_file(path: &str) -> bool {
    path.ends_with(".canvas")
}

/// The file of a published note or canvas in the content store.
pub fn content_file_of(path: &str) -> String {
    if is_canvas_file(path) {
        format!("{CANVASES_FOLDER}/{path}")
    } else {
        format!("{NOTES_FOLDER}/{path}")
    }
}

const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
const ENDS: [&str; 2] = ["none", "arrow"];
/// The styles of the image behind a group.
const BACKGROUND_STYLES: [&str; 3] = ["cover", "ratio", "repeat"];
/// The kinds of an image behind a group: the images of an embed in a note (issue 179).
const IMAGE_KINDS: [&str; 8] = ["avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"];

type Data = Map<String, Value>;

/// A kept node of a canvas, before the cards are shown or withheld.
#[derive(Clone, Debug)]
pub enum ReadNode {
    Node(Data),
    File {
        data: Data,
        /// The box and the color, which a withheld card keeps.
        card_box: Data,
        file: String,
    },
    Link {
        data: Data,
        /// The box and the color, which a withheld card keeps.
        card_box: Data,
        url: String,
    },
    Group {
        data: Data,
        /// The image behind the group, when it has one (issue 179).
        background: Option<String>,
    },
}

impl ReadNode {
    fn data(&self) -> &Data {
        match self {
            Self::Node(data)
            | Self::File { data, .. }
            | Self::Link { data, .. }
            | Self::Group { data, .. } => data,
        }
    }
}

/// A canvas as the cleaning step reads it.
#[derive(Clone, Debug)]
pub struct ReadCanvas {
    pub nodes: Vec<ReadNode>,
    pub edges: Vec<Data>,
    /// The link paths of the text of the text cards, each one time, sorted.
    pub link_paths: Vec<String>,
    /// The `file` of each file card, in the order of the nodes.
    pub cards: Vec<String>,
    /// The image behind each group that has one, in the order of the nodes (issue 179).
    pub backgrounds: Vec<String>,
}

fn not_canvas(reason: &str) -> String {
    format!("the canvas is not in the form of JSON Canvas 1.0: {reason}")
}

fn text(object: &Data, key: &str, place: &str) -> Result<String, String> {
    match object.get(key) {
        Some(Value::String(value)) => Ok(value.clone()),
        _ => Err(not_canvas(&format!("{place} has no text \"{key}\""))),
    }
}

fn optional_text(
    object: &Data,
    key: &str,
    place: &str,
    into: &mut Data,
    allowed: Option<&[&str]>,
) -> Result<(), String> {
    let Some(value) = object.get(key) else {
        return Ok(());
    };
    match value {
        Value::String(value) if allowed.is_none_or(|list| list.contains(&value.as_str())) => {
            into.insert(key.to_owned(), Value::String(value.clone()));
            Ok(())
        }
        _ => Err(not_canvas(&format!(
            "{place} has a key \"{key}\" of another form"
        ))),
    }
}

/// A required whole number: the nearest floating point number must be whole
/// and exact.
fn whole(object: &Data, key: &str, place: &str) -> Result<Value, String> {
    let number = match object.get(key) {
        Some(Value::Number(number)) => number.as_f64(),
        _ => None,
    };
    match number {
        Some(value)
            if value.is_finite()
                && value.fract() == 0.0
                && value.abs() <= 9_007_199_254_740_991.0 =>
        {
            // A negative zero is the whole number 0.
            #[allow(clippy::cast_possible_truncation)]
            Ok(Value::from(value as i64))
        }
        _ => Err(not_canvas(&format!(
            "{place} has no whole number \"{key}\""
        ))),
    }
}

/// Reads a group: its label and the image behind it (rule 9 of "The cleaned
/// canvas"), whose form is checked also when it is not shown.
fn read_group(
    node: &Data,
    place: &str,
    mut data: Data,
    backgrounds: &mut Vec<String>,
) -> Result<ReadNode, String> {
    optional_text(node, "label", place, &mut data, None)?;
    optional_text(node, "background", place, &mut data, None)?;
    optional_text(
        node,
        "backgroundStyle",
        place,
        &mut data,
        Some(&BACKGROUND_STYLES),
    )?;
    let background = data
        .get("background")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if let Some(file) = &background {
        backgrounds.push(file.clone());
    } else {
        data.remove("backgroundStyle");
    }
    Ok(ReadNode::Group { data, background })
}

/// Reads the bytes of a canvas (rules 1 to 4 and 6 of "The cleaned canvas").
/// `Err` is the reason why the canvas is held.
pub fn read_canvas(bytes: &[u8]) -> Result<ReadCanvas, String> {
    // The byte order mark stays: it is not JSON.
    let source = std::str::from_utf8(bytes).map_err(|_| "the canvas is not JSON".to_owned())?;
    let value = parse_json(source).map_err(|_| "the canvas is not JSON".to_owned())?;
    read_canvas_value(&value)
}

fn read_canvas_value(value: &Value) -> Result<ReadCanvas, String> {
    let Value::Object(top) = value else {
        return Err(not_canvas("it is not an object"));
    };
    let empty = Value::Array(Vec::new());
    let (Value::Array(nodes_value), Value::Array(edges_value)) = (
        top.get("nodes").unwrap_or(&empty),
        top.get("edges").unwrap_or(&empty),
    ) else {
        return Err(not_canvas("its nodes or its edges are not a list"));
    };
    let mut nodes = Vec::new();
    let mut cards = Vec::new();
    let mut backgrounds = Vec::new();
    let mut link_paths = BTreeSet::new();
    for (index, node) in nodes_value.iter().enumerate() {
        let place = format!("the node {}", index + 1);
        let Value::Object(node) = node else {
            return Err(not_canvas(&format!("{place} is not an object")));
        };
        let Some(Value::String(kind)) = node.get("type") else {
            return Err(not_canvas(&format!("{place} has no text \"type\"")));
        };
        if !matches!(kind.as_str(), "text" | "file" | "link" | "group") {
            // A node of a plugin is left out whole.
            continue;
        }
        let mut card_box = Data::new();
        card_box.insert("height".to_owned(), whole(node, "height", &place)?);
        card_box.insert("id".to_owned(), Value::String(text(node, "id", &place)?));
        card_box.insert("width".to_owned(), whole(node, "width", &place)?);
        card_box.insert("x".to_owned(), whole(node, "x", &place)?);
        card_box.insert("y".to_owned(), whole(node, "y", &place)?);
        optional_text(node, "color", &place, &mut card_box, None)?;
        let mut data = card_box.clone();
        data.insert("type".to_owned(), Value::String(kind.clone()));
        match kind.as_str() {
            "text" => {
                let card_text = text(node, "text", &place)?.replace("\r\n", "\n");
                link_paths.extend(link_paths_of(&card_text));
                data.insert("text".to_owned(), Value::String(card_text));
                nodes.push(ReadNode::Node(data));
            }
            "file" => {
                let file = text(node, "file", &place)?;
                data.insert("file".to_owned(), Value::String(file.clone()));
                optional_text(node, "subpath", &place, &mut data, None)?;
                cards.push(file.clone());
                nodes.push(ReadNode::File {
                    data,
                    card_box,
                    file,
                });
            }
            "link" => {
                let url = text(node, "url", &place)?;
                data.insert("url".to_owned(), Value::String(url.clone()));
                nodes.push(ReadNode::Link {
                    data,
                    card_box,
                    url,
                });
            }
            _ => nodes.push(read_group(node, &place, data, &mut backgrounds)?),
        }
    }
    let ids: HashSet<&Value> = nodes
        .iter()
        .filter_map(|node| node.data().get("id"))
        .collect();
    let mut edges = Vec::new();
    for (index, edge) in edges_value.iter().enumerate() {
        let place = format!("the edge {}", index + 1);
        let Value::Object(edge) = edge else {
            return Err(not_canvas(&format!("{place} is not an object")));
        };
        let mut kept = Data::new();
        for key in ["fromNode", "id", "toNode"] {
            kept.insert(key.to_owned(), Value::String(text(edge, key, &place)?));
        }
        optional_text(edge, "fromSide", &place, &mut kept, Some(&SIDES))?;
        optional_text(edge, "toSide", &place, &mut kept, Some(&SIDES))?;
        optional_text(edge, "fromEnd", &place, &mut kept, Some(&ENDS))?;
        optional_text(edge, "toEnd", &place, &mut kept, Some(&ENDS))?;
        optional_text(edge, "label", &place, &mut kept, None)?;
        optional_text(edge, "color", &place, &mut kept, None)?;
        // An edge to no node of the cleaned canvas cannot be drawn.
        if ids.contains(&kept["fromNode"]) && ids.contains(&kept["toNode"]) {
            edges.push(kept);
        }
    }
    Ok(ReadCanvas {
        nodes,
        edges,
        link_paths: link_paths.into_iter().collect(),
        cards,
        backgrounds,
    })
}

/// What the cleaning step needs to know of the vault and of the plan.
pub struct CanvasContext<'a> {
    /// The files of the scan: what a file card can show.
    pub files: &'a BTreeSet<String>,
    /// The files that a guard excludes.
    pub guarded: &'a BTreeSet<String>,
    /// The notes and the canvases that are published after the plan.
    pub published: &'a BTreeSet<String>,
    /// The files of the scan and of the folders of the deny list, by their names.
    pub index: &'a LinkIndex,
}

/// True when a file card of this file is shown (rule 5 of "The cleaned canvas").
#[allow(clippy::case_sensitive_file_extension_comparisons)]
pub fn is_shown_card(file: &str, context: &CanvasContext) -> bool {
    if !context.files.contains(file) || context.guarded.contains(file) {
        return false;
    }
    if file.ends_with(".md") || is_canvas_file(file) {
        return context.published.contains(file);
    }
    !is_canvas(file) && !small_letters(file).ends_with(".md")
}

/// True when the image behind a group is shown (rule 9 of "The cleaned
/// canvas", issue 179): a file that a file card shows as another file (not a
/// note and not a canvas) whose name ends in a kind of image, in small letters.
#[allow(clippy::case_sensitive_file_extension_comparisons)]
pub fn is_shown_background(file: &str, context: &CanvasContext) -> bool {
    if file.ends_with(".md") || is_canvas_file(file) || !is_shown_card(file, context) {
        return false;
    }
    let name = file.rsplit('/').next().unwrap_or(file);
    name.rsplit_once('.')
        .is_some_and(|(_, kind)| IMAGE_KINDS.contains(&kind.to_ascii_lowercase().as_str()))
}

/// The cleaned canvas, with its targets and its withheld cards.
#[derive(Debug)]
pub struct CleanedCanvas {
    /// The cleaned canvas, in the canonical form.
    pub cleaned: String,
    /// The links of the entry and the files of its attachments, each sorted by its link.
    pub targets: Targets,
    /// The `file` of each withheld file card, in the order of the nodes.
    pub withheld: Vec<String>,
    /// The `url` of each withheld link card, in the order of the nodes.
    pub withheld_addresses: Vec<String>,
}

/// True when the address of a link card is an absolute `http` or `https`
/// address (rule 6 of "The cleaned canvas"): it starts with `http://` or
/// `https://` in small letters, has more after it, holds no control
/// character and no space (U+0000 to U+0020, U+007F to U+009F), and has no
/// `@` before its first `/`, `?` or `#` (no user information).
pub fn is_web_address(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"));
    match rest {
        None | Some("") => false,
        // No user information: it can hold a password.
        Some(rest)
            if rest
                .split(['/', '?', '#'])
                .next()
                .is_some_and(|authority| authority.contains('@')) =>
        {
            false
        }
        Some(_) => !url
            .chars()
            .any(|character| character <= '\u{20}' || ('\u{7f}'..='\u{9f}').contains(&character)),
    }
}

/// Rewrites a stored cleaned canvas (section "The stored canvases after a
/// removal"): each file card whose file is gone becomes a withheld card, each
/// group whose image is gone loses it, and every other node and every edge
/// stays. `None` when no card is gone, with
/// the files of the withheld cards otherwise.
///
/// # Errors
///
/// The text is not an object with the lists `nodes` and `edges`: only the
/// tool writes it.
pub fn without_gone_cards(
    stored: &str,
    gone: &dyn Fn(&str) -> bool,
) -> Result<Option<(String, Vec<String>)>, String> {
    let value = parse_json(stored)?;
    let invalid =
        || "a stored cleaned canvas is not an object with the lists nodes and edges".to_owned();
    let Value::Object(top) = value else {
        return Err(invalid());
    };
    let (Some(Value::Array(nodes)), Some(Value::Array(edges))) =
        (top.get("nodes"), top.get("edges"))
    else {
        return Err(invalid());
    };
    let mut files = Vec::new();
    let nodes: Vec<Value> = nodes
        .iter()
        .map(|node| match node {
            Value::Object(object)
                if object.get("type").and_then(Value::as_str) == Some("group")
                    && object
                        .get("background")
                        .and_then(Value::as_str)
                        .is_some_and(gone) =>
            {
                // A group whose image is gone keeps its frame and its label (issue 179).
                let mut group = object.clone();
                if let Some(Value::String(file)) = group.remove("background") {
                    files.push(file);
                }
                group.remove("backgroundStyle");
                Value::Object(group)
            }
            Value::Object(object)
                if object.get("type").and_then(Value::as_str) == Some("file")
                    && object.get("file").and_then(Value::as_str).is_some_and(gone) =>
            {
                files.push(
                    object
                        .get("file")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                );
                let mut card = Data::new();
                card.insert("type".to_owned(), Value::String(WITHHELD.to_owned()));
                for key in ["color", "height", "id", "width", "x", "y"] {
                    if let Some(item) = object.get(key) {
                        card.insert(key.to_owned(), item.clone());
                    }
                }
                Value::Object(card)
            }
            other => other.clone(),
        })
        .collect();
    if files.is_empty() {
        return Ok(None);
    }
    let mut canvas = Data::new();
    canvas.insert("edges".to_owned(), Value::Array(edges.clone()));
    canvas.insert("nodes".to_owned(), Value::Array(nodes));
    let cleaned = to_canonical_json(&Value::Object(canvas)).map_err(|error| error.to_string())?;
    Ok(Some((cleaned, files)))
}

/// The targets of a canvas (rule 4 of "The entry of a canvas in the manifest").
#[allow(clippy::case_sensitive_file_extension_comparisons)]
pub fn canvas_targets(read: &ReadCanvas, path: &str, context: &CanvasContext) -> Targets {
    let Targets {
        mut links,
        mut files,
    } = resolve_links(&read.link_paths, path, context.index, context.guarded);
    let mut taken: HashSet<String> = links
        .iter()
        .chain(files.iter())
        .map(|item| item.link.clone())
        .collect();
    for file in &read.cards {
        if taken.contains(file) || !is_shown_card(file, context) {
            continue;
        }
        taken.insert(file.clone());
        let item = NoteLink {
            link: file.clone(),
            path: file.clone(),
        };
        if file.ends_with(".md") {
            links.push(item);
        } else if !is_canvas_file(file) {
            files.push(item);
        }
    }
    // The image behind a group is an attachment of the canvas (issue 179).
    for file in &read.backgrounds {
        if taken.contains(file) || !is_shown_background(file, context) {
            continue;
        }
        taken.insert(file.clone());
        files.push(NoteLink {
            link: file.clone(),
            path: file.clone(),
        });
    }
    links.sort_by(|one, two| one.link.cmp(&two.link));
    files.sort_by(|one, two| one.link.cmp(&two.link));
    Targets { links, files }
}

/// Cleans a canvas that `read_canvas` read: its shown cards and its withheld cards (rule 5).
pub fn clean_canvas(read: &ReadCanvas, path: &str, context: &CanvasContext) -> CleanedCanvas {
    let mut withheld = Vec::new();
    let mut withheld_addresses = Vec::new();
    let nodes: Vec<Value> = read
        .nodes
        .iter()
        .map(|node| match node {
            ReadNode::File {
                data,
                card_box,
                file,
            } => {
                if is_shown_card(file, context) {
                    Value::Object(data.clone())
                } else {
                    withheld.push(file.clone());
                    let mut card = card_box.clone();
                    card.insert("type".to_owned(), Value::String(WITHHELD.to_owned()));
                    Value::Object(card)
                }
            }
            ReadNode::Link {
                data,
                card_box,
                url,
            } => {
                if is_web_address(url) {
                    Value::Object(data.clone())
                } else {
                    withheld_addresses.push(url.clone());
                    let mut card = card_box.clone();
                    card.insert("type".to_owned(), Value::String(WITHHELD.to_owned()));
                    Value::Object(card)
                }
            }
            ReadNode::Node(data) => Value::Object(data.clone()),
            ReadNode::Group { data, background } => {
                let mut group = data.clone();
                if background
                    .as_deref()
                    .is_some_and(|file| !is_shown_background(file, context))
                {
                    // The group shows with no image: nothing of the file leaves the vault.
                    group.remove("background");
                    group.remove("backgroundStyle");
                }
                Value::Object(group)
            }
        })
        .collect();
    let mut canvas = Data::new();
    canvas.insert(
        "edges".to_owned(),
        Value::Array(read.edges.iter().cloned().map(Value::Object).collect()),
    );
    canvas.insert("nodes".to_owned(), Value::Array(nodes));
    CleanedCanvas {
        // The data holds texts and whole numbers only, so it has a canonical form
        // unless it is deeper than the limit, which a canvas cannot be.
        cleaned: to_canonical_json(&Value::Object(canvas))
            .expect("a cleaned canvas has a canonical form"),
        targets: canvas_targets(read, path, context),
        withheld,
        withheld_addresses,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::{CanvasContext, clean_canvas, is_web_address, read_canvas, without_gone_cards};
    use crate::links::{LinkIndex, NoteLink};
    use serde_json::Value;

    /// The cases that the TypeScript implementation reads too
    /// (`apps/plugin/src/publishing/canvas.spec.ts`).
    const CASES: &str = include_str!("../../fixtures/canonical/canvas.json");

    fn set(cases: &Value, name: &str) -> BTreeSet<String> {
        cases[name]
            .as_array()
            .expect("the file has the list")
            .iter()
            .map(|item| item.as_str().expect("a text").to_owned())
            .collect()
    }

    fn items(case: &Value, name: &str) -> Vec<NoteLink> {
        case[name].as_array().map_or_else(Vec::new, |list| {
            list.iter()
                .map(|item| NoteLink {
                    link: item["link"].as_str().expect("a link").to_owned(),
                    path: item["path"].as_str().expect("a path").to_owned(),
                })
                .collect()
        })
    }

    fn bytes_of(case: &Value) -> Vec<u8> {
        match case["hex"].as_str() {
            Some(hex) => (0..hex.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hexadecimal"))
                .collect(),
            None => case["text"].as_str().unwrap_or("").as_bytes().to_vec(),
        }
    }

    #[test]
    fn rewrites_each_shared_stored_canvas_as_the_file_states() {
        let shared: Value = serde_json::from_str(CASES).expect("the cases file is JSON");
        let stored = shared["stored"].as_array().expect("the file has the list");
        assert!(stored.len() >= 4);
        for case in stored {
            let name = case["name"].as_str().expect("a name");
            let gone: Vec<&str> = case["gone"]
                .as_array()
                .expect("a list")
                .iter()
                .filter_map(Value::as_str)
                .collect();
            let rewrite =
                without_gone_cards(case["stored"].as_str().expect("a text"), &|file: &str| {
                    gone.contains(&file)
                })
                .expect("a stored canvas");
            if case["unchanged"].as_bool() == Some(true) {
                assert_eq!(rewrite, None, "{name}");
            } else {
                let files: Vec<String> = case["files"]
                    .as_array()
                    .expect("a list")
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect();
                assert_eq!(
                    rewrite,
                    Some((case["cleaned"].as_str().expect("a text").to_owned(), files)),
                    "{name}"
                );
            }
        }
    }

    #[test]
    fn shows_only_an_absolute_http_or_https_address() {
        assert!(is_web_address("https://example.org"));
        assert!(!is_web_address("obsidian://open?file=x"));
        assert!(is_web_address("https://example.org/\u{a0}"));
        assert!(!is_web_address("https://example.org/\u{9f}"));
        assert!(!is_web_address("https://user:secret@example.org"));
        assert!(is_web_address("https://example.org/a@b"));
    }

    #[test]
    fn cleans_each_shared_canvas_as_the_file_states() {
        let shared: Value = serde_json::from_str(CASES).expect("the cases file is JSON");
        let files = set(&shared, "files");
        let guarded = set(&shared, "guarded");
        let published = set(&shared, "published");
        let index = LinkIndex::new(&files);
        let context = CanvasContext {
            files: &files,
            guarded: &guarded,
            published: &published,
            index: &index,
        };
        let cases = shared["cases"].as_array().expect("the file has the cases");
        let mut held = 0;
        let mut with_withheld = 0;
        let mut checked = 0;
        for case in cases {
            let name = case["name"].as_str().expect("a name");
            let path = case["path"].as_str().expect("a path");
            let read = read_canvas(&bytes_of(case));
            if case["held"].as_bool() == Some(true) {
                assert!(read.is_err(), "{name}");
                held += 1;
                continue;
            }
            let read = read.unwrap_or_else(|reason| panic!("{name}: held: {reason}"));
            let cleaned = clean_canvas(&read, path, &context);
            let expected = case["cleaned"].as_str().unwrap_or("");
            assert_eq!(cleaned.cleaned, expected, "{name}");
            assert_eq!(cleaned.targets.links, items(case, "links"), "{name}");
            assert_eq!(cleaned.targets.files, items(case, "attachments"), "{name}");
            let withheld: Vec<&str> = case["withheld"].as_array().map_or_else(Vec::new, |list| {
                list.iter().filter_map(Value::as_str).collect()
            });
            assert_eq!(cleaned.withheld, withheld, "{name}");
            let addresses: Vec<&str> = case["withheldAddresses"]
                .as_array()
                .map_or_else(Vec::new, |list| {
                    list.iter().filter_map(Value::as_str).collect()
                });
            assert_eq!(cleaned.withheld_addresses, addresses, "{name}");
            if !withheld.is_empty() {
                with_withheld += 1;
            }
            for file in &withheld {
                let line = format!("\"file\": {}", serde_json::to_string(file).expect("text"));
                assert!(!expected.contains(&line), "{name}");
                checked += 1;
            }
            for mark in [
                "\"file\": \"Private/",
                "\"file\": \"Denied/",
                "#Costs",
                "#Beans",
                "styleAttributes",
            ] {
                assert!(!expected.contains(mark), "{name}: {mark}");
            }
            // Issue 179: a group keeps only the image of a file that a card could show.
            for line in expected
                .lines()
                .filter(|line| line.contains("\"background\""))
            {
                let kept = line.trim();
                assert!(
                    kept == "\"background\": \"Attachments/plot.png\","
                        || kept == "\"background\": \"Attachments/field.JPG\",",
                    "{name}: {kept}"
                );
            }
        }
        assert!(held > 20);
        assert!(with_withheld > 5);
        assert!(checked > 15);
    }
}
