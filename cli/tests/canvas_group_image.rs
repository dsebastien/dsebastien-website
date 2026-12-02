//! The image behind a group (issue 179, D10, rule 9 of "The cleaned canvas"),
//! through the commands of the program on a copy of the fixture vault: an
//! attachment of the canvas, with the guards of an attachment of a note, and
//! the order of time of its removal. The same scenarios run in the TypeScript
//! tool (`apps/plugin/src/publishing/canvas-group-image.spec.ts`), and
//! `parity/canvas-group-image.spec.ts` compares the two. Invented names only.

mod support;

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Output;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use support::{TestStores, text};

const TIME: &str = "2031-06-01T08:00:00Z";
const LATER: &str = "2031-06-02T08:00:00Z";
const BOARD: &str = "Boards/Shade map.canvas";
const MEADOW: &str = "Attachments/wide-meadow.png";
const LOCKED_IMAGE: &str = "90 Locked Shed/Attachments/shed-key.png";

/// Each image behind a group that never leaves the vault.
const REFUSED: [&str; 15] = [
    LOCKED_IMAGE,
    "Attachments/seed-catalog.pdf",
    "10 Garden/Compost basics.md",
    "50 Field guide/Bed layout.canvas",
    "Attachments/no such image.png",
    ".trash/old-meadow.png",
    "../Attachments/wide-meadow.png",
    "Attachments/../Attachments/wide-meadow.png",
    "/Attachments/wide-meadow.png",
    "http://example.org/wide-meadow.png",
    "file:///Attachments/wide-meadow.png",
    "obsidian://open?file=Attachments%2Fwide-meadow.png",
    "attachments/wide-meadow.png",
    "Attachments/Wide-meadow.png",
    "",
];

fn group(id: &str, background: Option<&str>, style: Option<&str>) -> Value {
    let mut node = json!({
        "id": id, "type": "group", "label": format!("Group {id}"),
        "x": 0, "y": 0, "width": 400, "height": 300
    });
    if let Some(file) = background {
        node["background"] = json!(file);
    }
    if let Some(style) = style {
        node["backgroundStyle"] = json!(style);
    }
    node
}

fn board(nodes: &[Value]) -> String {
    json!({ "nodes": nodes, "edges": [] }).to_string()
}

fn three_styles() -> String {
    board(&[
        group("cover", Some(MEADOW), Some("cover")),
        group("ratio", Some(MEADOW), Some("ratio")),
        group("repeat", Some(MEADOW), Some("repeat")),
        group("locked", Some(LOCKED_IMAGE), Some("cover")),
    ])
}

struct Setup {
    stores: TestStores,
    vault: PathBuf,
    copy: PathBuf,
}

fn errors_of(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn set_up(canvas: &str) -> Setup {
    let stores = TestStores::new();
    let vault = stores.copy_fixture_vault();
    fs::create_dir_all(vault.join("Boards")).expect("the folder can be made");
    fs::write(vault.join(BOARD), canvas).expect("the board can be written");
    fs::create_dir_all(vault.join(".trash")).expect("the folder can be made");
    fs::copy(vault.join(MEADOW), vault.join(".trash/old-meadow.png")).expect("a copy");
    let copy = stores.make_content_store_copy();
    Setup {
        stores,
        vault,
        copy,
    }
}

/// The files of a folder, below it, with slashes, the git folder aside.
fn files_of(folder: &Path) -> Vec<String> {
    fn walk(folder: &Path, prefix: &str, found: &mut Vec<String>) {
        for entry in fs::read_dir(folder).expect("the folder can be read") {
            let entry = entry.expect("the entry can be read");
            let name = entry.file_name().to_string_lossy().into_owned();
            if prefix.is_empty() && name == ".git" {
                continue;
            }
            let path = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            if entry.path().is_dir() {
                walk(&entry.path(), &path, found);
            } else {
                found.push(path);
            }
        }
    }
    let mut found = Vec::new();
    walk(folder, "", &mut found);
    found.sort();
    found
}

impl Setup {
    fn run(&self, arguments: &[&str]) -> Output {
        support::program()
            .args(arguments)
            .arg("--vault")
            .arg(&self.vault)
            .arg("--content-store")
            .arg(&self.copy)
            .output()
            .expect("the program starts")
    }

    fn plan(&self, selection: &[String]) -> Value {
        let mut arguments = vec!["plan"];
        arguments.extend(selection.iter().map(String::as_str));
        let output = self.run(&arguments);
        assert!(output.status.success(), "{}", errors_of(&output));
        serde_json::from_slice(&output.stdout).expect("the plan is JSON")
    }

    fn apply(&self, planned: &Value, time: &str) {
        let id = planned["id"].as_str().expect("the plan has an id");
        let output = self.run(&[
            "publish",
            "--plan",
            id,
            "--time",
            time,
            "--attachment-storage",
            text(self.stores.attachment_storage()),
            "--no-deploy",
        ]);
        assert!(output.status.success(), "{}", errors_of(&output));
    }

    fn publish_board(&self) -> Value {
        let planned = self.plan(&[format!("--include={BOARD}")]);
        self.apply(&planned, TIME);
        planned
    }

    fn entry(&self) -> Option<Value> {
        files_of(&self.copy)
            .iter()
            .filter(|name| name.starts_with("manifest/"))
            .map(|name| {
                let text = fs::read_to_string(self.copy.join(name)).expect("the entry is text");
                serde_json::from_str::<Value>(&text).expect("the entry is JSON")
            })
            .find(|entry| entry["path"] == BOARD)
    }

    fn nodes(&self) -> Value {
        let text = fs::read_to_string(self.copy.join("canvases").join(BOARD))
            .expect("the canvas is in the store");
        serde_json::from_str::<Value>(&text).expect("the canvas is JSON")["nodes"].clone()
    }

    fn storage(&self) -> Vec<String> {
        files_of(self.stores.attachment_storage())
    }

    fn key_of(&self, path: &str) -> String {
        let bytes = fs::read(self.vault.join(path)).expect("the file can be read");
        let mut digest = String::new();
        for byte in Sha256::digest(&bytes) {
            write!(digest, "{byte:02x}").expect("a text can be written");
        }
        digest
    }

    /// Every file of the content store with its text, the git folder aside.
    fn everything(&self) -> String {
        files_of(&self.copy)
            .iter()
            .map(|name| {
                format!(
                    "{name}\n{}",
                    fs::read_to_string(self.copy.join(name)).unwrap_or_default()
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

fn plain(id: &str) -> Value {
    group(id, None, None)
}

#[test]
fn an_image_behind_a_group_leaves_the_vault_as_an_attachment_in_the_three_styles() {
    let setup = set_up(&three_styles());
    let planned = setup.publish_board();
    assert_eq!(planned["plan"]["publish"], json!([BOARD]));
    assert_eq!(planned["withheldCards"], json!([]));
    assert_eq!(
        setup.nodes(),
        json!([
            group("cover", Some(MEADOW), Some("cover")),
            group("ratio", Some(MEADOW), Some("ratio")),
            group("repeat", Some(MEADOW), Some("repeat")),
            plain("locked"),
        ])
    );
    let key = setup.key_of(MEADOW);
    let entry = setup.entry().expect("the canvas has an entry");
    let attachments = entry["attachments"].as_array().expect("a list");
    assert_eq!(attachments.len(), 1);
    assert_eq!(attachments[0]["link"], MEADOW);
    assert_eq!(attachments[0]["hash"], format!("sha256:{key}"));
    assert_eq!(setup.storage(), vec![key]);
    let everything = setup.everything();
    assert!(!everything.contains("shed-key"));
    assert!(!everything.contains(&setup.key_of(LOCKED_IMAGE)));
}

#[test]
fn an_image_under_a_guard_or_outside_the_vault_never_leaves_it() {
    let nodes: Vec<Value> = REFUSED
        .iter()
        .enumerate()
        .map(|(index, file)| group(&format!("g{index}"), Some(file), Some("ratio")))
        .collect();
    let setup = set_up(&board(&nodes));
    let planned = setup.publish_board();
    assert_eq!(planned["plan"]["publish"], json!([BOARD]));
    let expected: Vec<Value> = (0..REFUSED.len())
        .map(|index| plain(&format!("g{index}")))
        .collect();
    assert_eq!(setup.nodes(), json!(expected));
    assert_eq!(setup.entry().expect("an entry")["attachments"], json!([]));
    assert_eq!(setup.storage(), Vec::<String>::new());
    let everything = setup.everything();
    for part in [
        "meadow",
        "seed-catalog",
        "shed-key",
        "example.org",
        "Bed layout",
    ] {
        assert!(!everything.contains(part), "{part}");
    }
}

#[test]
fn an_image_above_the_size_limit_holds_the_canvas() {
    let huge = "Attachments/huge-field.png";
    let setup = set_up(&board(&[group("g", Some(huge), None)]));
    let file = fs::File::create(setup.vault.join(huge)).expect("the file can be made");
    file.set_len(101 * 1024 * 1024).expect("a sparse file");
    drop(file);
    let planned = setup.publish_board();
    assert_eq!(planned["plan"]["publish"], json!([]));
    assert_eq!(
        planned["tooLarge"],
        json!([{ "file": huge, "path": BOARD, "size": 101 * 1024 * 1024 }])
    );
    assert!(!setup.copy.join("canvases").join(BOARD).exists());
    assert_eq!(setup.storage(), Vec::<String>::new());
}

#[test]
fn a_removed_image_leaves_the_store_and_the_storage_with_no_withdrawn_key() {
    let setup = set_up(&three_styles());
    setup.publish_board();
    let key = setup.key_of(MEADOW);
    assert_eq!(setup.storage(), vec![key.clone()]);
    fs::write(setup.vault.join(BOARD), board(&[plain("cover")])).expect("an edit");
    let planned = setup.plan(&[]);
    assert_eq!(planned["plan"]["update"], json!([BOARD]));
    assert_eq!(
        planned["attachmentsRemoved"],
        json!([{ "key": key, "path": MEADOW }])
    );
    setup.apply(&planned, LATER);
    assert_eq!(setup.entry().expect("an entry")["attachments"], json!([]));
    assert_eq!(setup.storage(), Vec::<String>::new());
    assert!(!setup.copy.join("withdrawn.json").exists());
}

#[test]
fn an_unpublish_of_the_canvas_takes_its_image_off() {
    let setup = set_up(&three_styles());
    setup.publish_board();
    let output = setup.run(&[
        "unpublish",
        &format!("--path={BOARD}"),
        "--time",
        LATER,
        "--attachment-storage",
        text(setup.stores.attachment_storage()),
        "--no-deploy",
    ]);
    assert!(output.status.success(), "{}", errors_of(&output));
    let entry = setup.entry().expect("an entry");
    assert_eq!(entry["state"], "unpublished");
    assert_eq!(entry["attachments"], json!([]));
    assert_eq!(setup.storage(), Vec::<String>::new());
    assert!(!setup.copy.join("withdrawn.json").exists());
}

#[test]
fn an_image_that_comes_under_a_guard_leaves_a_held_canvas_and_is_withdrawn() {
    for hold in [true, false] {
        let setup = set_up(&three_styles());
        setup.publish_board();
        let key = setup.key_of(MEADOW);
        fs::create_dir_all(setup.vault.join("90 Locked Shed/Attachments")).expect("a folder");
        fs::rename(
            setup.vault.join(MEADOW),
            setup
                .vault
                .join("90 Locked Shed/Attachments/wide-meadow.png"),
        )
        .expect("a move");
        // An agent face names the canvas that loses a file under a guard (rule 10
        // of "The edits of the guards").
        let mut selection = vec![format!("--accept={BOARD}")];
        if hold {
            selection.push(format!("--hold={BOARD}"));
        }
        let planned = setup.plan(&selection);
        setup.apply(&planned, LATER);
        let expected: Vec<Value> = ["cover", "ratio", "repeat", "locked"]
            .iter()
            .map(|id| plain(id))
            .collect();
        assert_eq!(setup.nodes(), json!(expected), "hold: {hold}");
        assert_eq!(setup.entry().expect("an entry")["attachments"], json!([]));
        assert_eq!(setup.storage(), Vec::<String>::new(), "hold: {hold}");
        let withdrawn: Value = serde_json::from_str(
            &fs::read_to_string(setup.copy.join("withdrawn.json")).expect("the file"),
        )
        .expect("JSON");
        assert_eq!(withdrawn, json!({ "keys": [key] }), "hold: {hold}");
    }
}
