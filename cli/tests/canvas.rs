//! The publication of a canvas (R129, issue 161), through the commands of the
//! program on a copy of the fixture vault: the cleaned canvas and its entry,
//! the withheld cards in the plan, a canvas that is not JSON, the unpublish,
//! the takedown and the forced removal. The same scenarios run in the
//! TypeScript tool (`apps/plugin/src/publishing/canvas-publication.spec.ts`),
//! and `parity/publication-canvas.spec.ts` compares the two.

mod support;

use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Output;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use support::{TestStores, text};

const TIME: &str = "2031-04-01T08:00:00Z";
const LATER: &str = "2031-04-02T08:00:00Z";
const BOARD: &str = "Boards/Beds board.canvas";
const COMPOST: &str = "10 Garden/Compost basics.md";
const DRAFT: &str = "10 Garden/Winter plan (draft).md";
const ALARM: &str = "90 Locked Shed/Greenhouse alarm code.md";
const DISPUTE: &str = "10 Garden/Neighbour dispute.md";
const MISSING: &str = "10 Garden/A note that does not exist.md";
const IMAGE: &str = "Attachments/garden-plan.png";
const LOCKED_IMAGE: &str = "90 Locked Shed/Attachments/shed-key.png";

/// The words of the board that only a note that is not published, a guard or
/// a plugin hold.
const SECRETS: [&str; 9] = [
    "Winter plan",
    "A heading of the draft",
    "Greenhouse alarm",
    "Neighbour dispute",
    "does not exist",
    "Locked Shed",
    "shed-key",
    "mindmap",
    "pluginData",
];

/// An invented board with a card of each kind and a card of each kind of note
/// that is not published.
fn board_text() -> String {
    let board = json!({
        "nodes": [
            {
                "id": "g1", "type": "group", "label": "North bed",
                "background": LOCKED_IMAGE, "x": -40, "y": -40, "width": 900, "height": 700
            },
            {
                "id": "t1", "type": "text",
                "text": "Sow the beans after the [[Compost basics]].\r\nWater twice a week.",
                "x": 0, "y": 0, "width": 300, "height": 120
            },
            {
                "id": "f1", "type": "file", "file": COMPOST, "subpath": "#Compost basics",
                "x": 400, "y": 0, "width": 300, "height": 200
            },
            {
                "id": "f2", "type": "file", "file": DRAFT, "subpath": "#A heading of the draft",
                "x": 0, "y": 200, "width": 300, "height": 200, "color": "3"
            },
            { "id": "f3", "type": "file", "file": ALARM, "x": 400, "y": 250, "width": 200, "height": 100 },
            { "id": "f4", "type": "file", "file": DISPUTE, "x": 0, "y": 450, "width": 200, "height": 100 },
            { "id": "f5", "type": "file", "file": MISSING, "x": 250, "y": 450, "width": 200, "height": 100 },
            { "id": "f6", "type": "file", "file": IMAGE, "x": 500, "y": 450, "width": 200, "height": 150 },
            { "id": "f7", "type": "file", "file": LOCKED_IMAGE, "x": 700, "y": 450, "width": 100, "height": 100 },
            { "id": "p1", "type": "mindmap", "file": DRAFT, "x": 0, "y": 0, "width": 10, "height": 10 },
            {
                "id": "l1", "type": "link", "url": "https://example.org/seed-swap",
                "x": 800, "y": 0, "width": 200, "height": 100, "pluginData": DRAFT
            }
        ],
        "edges": [
            { "id": "e1", "fromNode": "t1", "toNode": "f2", "label": "the plan of the winter", "toEnd": "arrow" },
            { "id": "e2", "fromNode": "f1", "fromSide": "bottom", "toNode": "f6", "toSide": "top" },
            { "id": "e3", "fromNode": "t1", "toNode": "p1" }
        ],
        "pluginData": { "lastOpened": DRAFT }
    });
    format!("{board}\n")
}

/// A copy of the fixture vault with the board, and of the content store.
struct Setup {
    stores: TestStores,
    vault: PathBuf,
    copy: PathBuf,
}

fn set_up() -> Setup {
    let stores = TestStores::new();
    let vault = stores.copy_fixture_vault();
    fs::create_dir_all(vault.join("Boards")).expect("the folder can be made");
    fs::write(vault.join(BOARD), board_text()).expect("the board can be written");
    let copy = stores.make_content_store_copy();
    Setup {
        stores,
        vault,
        copy,
    }
}

fn errors_of(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn strings(list: &Value) -> Vec<String> {
    list.as_array()
        .expect("the value is a list")
        .iter()
        .map(|item| item.as_str().expect("the item is a text").to_owned())
        .collect()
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

    fn json_of(&self, arguments: &[&str]) -> Value {
        let output = self.run(arguments);
        assert!(output.status.success(), "{}", errors_of(&output));
        serde_json::from_slice(&output.stdout).expect("the output is JSON")
    }

    /// The plan of a selection, with the id that names it. It accepts every
    /// forced removal, as the author who saw the plan.
    fn plan(&self, include: &[&str]) -> Value {
        let mut arguments = vec!["plan".to_owned()];
        arguments.extend(include.iter().map(|path| format!("--include={path}")));
        let call = |arguments: &[String]| {
            let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
            self.json_of(&arguments)
        };
        let planned = call(&arguments);
        let forced = strings(&planned["plan"]["forcedRemove"]);
        if forced.is_empty() {
            return planned;
        }
        arguments.extend(forced.iter().map(|path| format!("--accept={path}")));
        call(&arguments)
    }

    fn apply(&self, planned: &Value, time: &str) -> Value {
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
        serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|_| panic!("the report is JSON: {}", errors_of(&output)))
    }

    fn unpublish(&self, path: &str) -> Value {
        let output = self.run(&[
            "unpublish",
            &format!("--path={path}"),
            "--time",
            LATER,
            "--attachment-storage",
            text(self.stores.attachment_storage()),
            "--no-deploy",
        ]);
        assert!(output.status.success(), "{}", errors_of(&output));
        serde_json::from_slice(&output.stdout).expect("the report is JSON")
    }

    fn takedown(&self, path: &str) -> Value {
        let output = self.run(&[
            "takedown",
            &format!("--path={path}"),
            "--time",
            LATER,
            "--attachment-storage",
            text(self.stores.attachment_storage()),
            "--no-deploy",
        ]);
        assert!(output.status.success(), "{}", errors_of(&output));
        serde_json::from_slice(&output.stdout).expect("the report is JSON")
    }

    /// The manifest entry of a path in the copy, as data.
    fn entry_of(&self, path: &str) -> Option<Value> {
        files_of(&self.copy)
            .iter()
            .filter(|name| name.starts_with("manifest/"))
            .map(|name| {
                let text = fs::read_to_string(self.copy.join(name)).expect("the entry is text");
                serde_json::from_str::<Value>(&text).expect("the entry is JSON")
            })
            .find(|entry| entry["path"] == path)
    }

    fn has_cleaned_canvas(&self) -> bool {
        files_of(&self.copy)
            .iter()
            .any(|name| name.starts_with("canvases/"))
    }
}

/// The nodes and the edges of the cleaned board.
fn assert_cleaned_canvas(board: &Value) {
    let kinds: Vec<(String, String)> = board["nodes"]
        .as_array()
        .expect("the nodes are a list")
        .iter()
        .map(|node| {
            (
                node["id"].as_str().expect("an id").to_owned(),
                node["type"].as_str().expect("a type").to_owned(),
            )
        })
        .collect();
    let expected: Vec<(String, String)> = [
        ("g1", "group"),
        ("t1", "text"),
        ("f1", "file"),
        ("f2", "withheld"),
        ("f3", "withheld"),
        ("f4", "withheld"),
        ("f5", "withheld"),
        ("f6", "file"),
        ("f7", "withheld"),
        ("l1", "link"),
    ]
    .iter()
    .map(|(id, kind)| ((*id).to_owned(), (*kind).to_owned()))
    .collect();
    assert_eq!(kinds, expected);
    assert_eq!(
        board["nodes"][3],
        json!({
            "color": "3", "height": 200, "id": "f2", "type": "withheld",
            "width": 300, "x": 0, "y": 200
        })
    );
    assert_eq!(
        board["nodes"][1]["text"],
        "Sow the beans after the [[Compost basics]].\nWater twice a week."
    );
    assert_eq!(
        board["edges"],
        json!([
            {
                "fromNode": "t1", "id": "e1", "label": "the plan of the winter",
                "toEnd": "arrow", "toNode": "f2"
            },
            { "fromNode": "f1", "fromSide": "bottom", "id": "e2", "toNode": "f6", "toSide": "top" }
        ])
    );
}

#[test]
fn writes_the_cleaned_canvas_and_an_entry_with_no_aliases_and_leaves_the_canvas_as_it_is() {
    let setup = set_up();
    // The queue lists no canvas before issue 164; a plan takes one by its path.
    let queue = setup.json_of(&["status"]);
    assert!(!strings(&queue["new"]).contains(&BOARD.to_owned()));
    let planned = setup.plan(&[BOARD, COMPOST]);
    assert_eq!(strings(&planned["plan"]["publish"]), [COMPOST, BOARD]);

    let report = setup.apply(&planned, TIME);

    assert_eq!(strings(&report["published"]), [COMPOST, BOARD]);
    let cleaned = fs::read_to_string(setup.copy.join("canvases").join(BOARD))
        .expect("the cleaned canvas is in the content store");
    let board: Value = serde_json::from_str(&cleaned).expect("the cleaned canvas is JSON");
    assert_cleaned_canvas(&board);

    let entry = setup.entry_of(BOARD).expect("the canvas has an entry");
    let mut keys: Vec<&String> = entry.as_object().expect("an object").keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "attachments",
            "cleanedHash",
            "cleaningVersion",
            "fingerprints",
            "firstPublished",
            "formerPaths",
            "id",
            "lastPublished",
            "links",
            "path",
            "sourceHash",
            "state"
        ]
    );
    assert_eq!(entry["cleaningVersion"], 1);
    assert_eq!(
        entry["links"],
        json!([
            { "link": "10 Garden/Compost basics.md", "path": COMPOST },
            { "link": "Compost basics", "path": COMPOST }
        ])
    );
    let attachments: Vec<&str> = entry["attachments"]
        .as_array()
        .expect("a list")
        .iter()
        .map(|item| item["link"].as_str().expect("a link"))
        .collect();
    assert_eq!(attachments, [IMAGE]);
    let mut digest = String::new();
    for byte in Sha256::digest(board_text().as_bytes()) {
        write!(digest, "{byte:02x}").expect("a text can be written");
    }
    assert_eq!(entry["sourceHash"], format!("sha256:{digest}"));
    // The fingerprint of a canvas is its source hash (issue 163).
    assert_eq!(
        entry["fingerprints"],
        json!({ "hashes": [format!("sha256:{digest}")], "ignoredProperties": ["created", "updated"] })
    );
    // The tool never writes into a canvas: no state property.
    assert_eq!(
        fs::read_to_string(setup.vault.join(BOARD)).expect("the board can be read"),
        board_text()
    );
}

/// The heart of issue 161: no path, no heading, no title and no text of a
/// note that is not published, under a guard or missing, and no key or node
/// kind of a plugin, reaches the content store through a canvas.
#[test]
fn puts_nothing_of_a_withheld_card_of_a_group_image_or_of_a_plugin_into_the_content_store() {
    let setup = set_up();
    let planned = setup.plan(&[BOARD]);
    setup.apply(&planned, TIME);

    let cleaned = fs::read_to_string(setup.copy.join("canvases").join(BOARD))
        .expect("the cleaned canvas is in the content store");
    let entry = setup.entry_of(BOARD).expect("the canvas has an entry");
    assert_ne!(cleaned, "");
    for text in [cleaned, entry.to_string()] {
        for secret in SECRETS {
            assert!(!text.contains(secret), "{secret}");
        }
        assert!(!text.contains("background"));
    }
}

#[test]
fn lists_the_withheld_cards_of_each_canvas_in_the_plan_and_never_in_the_stored_plan() {
    let setup = set_up();

    let planned = setup.plan(&[BOARD]);

    let mut files = vec![MISSING, DISPUTE, DRAFT, ALARM, LOCKED_IMAGE, COMPOST];
    files.sort_unstable();
    assert_eq!(
        planned["withheldCards"],
        json!([{ "path": BOARD, "cards": 6, "files": files, "addresses": [] }])
    );
    assert_eq!(planned["heldCanvases"], json!([]));
    let id = planned["id"].as_str().expect("the plan has an id");
    let stored = fs::read_to_string(
        setup
            .copy
            .join(".git")
            .join("vault-publish")
            .join("plans")
            .join(format!("{id}.json")),
    )
    .expect("the plan is stored");
    assert!(stored.contains(BOARD));
    for secret in SECRETS {
        assert!(!stored.contains(secret), "{secret}");
    }
    assert!(!stored.contains("withheld"));
}

#[test]
fn says_it_on_the_error_output_in_the_form_that_the_parity_filter_drops() {
    let setup = set_up();

    let output = setup.run(&["plan", &format!("--include={BOARD}")]);

    assert!(output.status.success(), "{}", errors_of(&output));
    let errors = errors_of(&output);
    assert!(
        errors.contains(&format!(
            "warning: \"{BOARD}\" has 6 withheld cards: the cleaned canvas shows a placeholder for each (withheldCards)"
        )),
        "{errors}"
    );
}

#[test]
fn withholds_no_card_of_a_note_that_the_same_plan_publishes() {
    let setup = set_up();

    let planned = setup.plan(&[BOARD, COMPOST]);

    let files = strings(&planned["withheldCards"][0]["files"]);
    assert!(!files.contains(&COMPOST.to_owned()));
    assert_eq!(planned["withheldCards"][0]["cards"], 5);
}

#[test]
fn holds_a_canvas_that_is_not_json_with_a_reason_and_publishes_the_other_notes() {
    let setup = set_up();
    fs::write(setup.vault.join("Boards/Broken.canvas"), "{\"nodes\": [")
        .expect("the canvas can be written");
    fs::write(
        setup.vault.join("Boards/Odd.canvas"),
        "{\"nodes\": [{\"id\": \"a\", \"type\": \"text\", \"text\": \"\", \"x\": 0.5, \"y\": 0, \"width\": 1, \"height\": 1}]}",
    )
    .expect("the canvas can be written");

    let output = setup.run(&[
        "plan",
        "--include=Boards/Broken.canvas",
        "--include=Boards/Odd.canvas",
        &format!("--include={COMPOST}"),
    ]);
    assert!(output.status.success(), "{}", errors_of(&output));
    let planned: Value = serde_json::from_slice(&output.stdout).expect("the plan is JSON");

    let held: Vec<&str> = planned["heldCanvases"]
        .as_array()
        .expect("a list")
        .iter()
        .map(|item| item["path"].as_str().expect("a path"))
        .collect();
    assert_eq!(held, ["Boards/Broken.canvas", "Boards/Odd.canvas"]);
    assert!(
        planned["heldCanvases"][0]["reason"]
            .as_str()
            .expect("a reason")
            .contains("not JSON")
    );
    assert!(errors_of(&output).contains(
        "warning: \"Boards/Broken.canvas\" is held: the canvas is not JSON (heldCanvases)"
    ));
    assert_eq!(strings(&planned["plan"]["publish"]), [COMPOST]);
    let report = setup.apply(&planned, TIME);
    assert_eq!(strings(&report["published"]), [COMPOST]);
    assert!(!setup.has_cleaned_canvas());
}

#[test]
fn holds_a_canvas_whose_address_a_note_keeps() {
    let setup = set_up();
    fs::write(setup.vault.join(format!("{BOARD}.md")), "# Beds board\n")
        .expect("the note can be written");

    let planned = setup.plan(&[BOARD]);

    assert_eq!(planned["heldCanvases"][0]["path"], BOARD);
    assert_eq!(planned["plan"]["publish"], json!([]));
}

#[test]
fn refuses_a_name_that_ends_in_canvas_in_another_letter_case() {
    let setup = set_up();
    fs::write(setup.vault.join("Boards/Wall.CANVAS"), board_text())
        .expect("the file can be written");

    let queue = setup.json_of(&["status"]);
    assert!(!strings(&queue["new"]).contains(&"Boards/Wall.CANVAS".to_owned()));
    let output = setup.run(&["plan", "--include=Boards/Wall.CANVAS"]);
    assert!(!output.status.success());
    assert!(
        errors_of(&output).contains("is not a note or a canvas"),
        "{}",
        errors_of(&output)
    );
}

#[test]
fn an_unpublish_removes_the_cleaned_canvas_and_keeps_the_entry_as_unpublished() {
    let setup = set_up();
    setup.apply(&setup.plan(&[BOARD]), TIME);

    let report = setup.unpublish(BOARD);

    assert_eq!(strings(&report["removed"]), [BOARD]);
    assert!(!setup.copy.join("canvases").join(BOARD).exists());
    assert_eq!(
        setup.entry_of(BOARD).expect("the entry stays")["state"],
        "unpublished"
    );
}

#[test]
fn a_takedown_removes_the_cleaned_canvas_and_leaves_a_gone_entry() {
    let setup = set_up();
    setup.apply(&setup.plan(&[BOARD]), TIME);
    let published = setup.entry_of(BOARD).expect("the entry");

    let report = setup.takedown(BOARD);

    assert_eq!(strings(&report["takenDown"]), [BOARD]);
    assert!(!setup.copy.join("canvases").join(BOARD).exists());
    // Its paths only (issue 224): the address of the canvas answers 410.
    let gone = setup.entry_of(BOARD).expect("the gone entry");
    assert_eq!(gone["state"], "unpublished");
    assert_ne!(gone["id"], published["id"]);
    assert!(gone.get("aliases").is_none());
    assert_eq!(gone["links"], serde_json::json!([]));
    assert_eq!(gone["attachments"], serde_json::json!([]));
}

#[test]
fn a_canvas_moved_into_a_folder_of_the_deny_list_is_a_forced_removal() {
    let setup = set_up();
    setup.apply(&setup.plan(&[BOARD]), TIME);
    fs::rename(
        setup.vault.join(BOARD),
        setup.vault.join("90 Locked Shed/Beds board.canvas"),
    )
    .expect("the canvas can move");

    let planned = setup.plan(&[]);
    assert_eq!(strings(&planned["plan"]["forcedRemove"]), [BOARD]);
    let report = setup.apply(&planned, LATER);

    assert_eq!(strings(&report["forcedRemoved"]), [BOARD]);
    assert!(!setup.copy.join("canvases").join(BOARD).exists());
    assert!(setup.entry_of(BOARD).is_none());
}

#[test]
fn an_unpublish_of_a_note_withholds_its_card_in_the_stored_canvas_in_the_same_run() {
    let setup = set_up();
    setup.apply(&setup.plan(&[BOARD, COMPOST]), TIME);

    setup.unpublish(COMPOST);

    let stored = fs::read_to_string(setup.copy.join("canvases").join(BOARD))
        .expect("the cleaned canvas stays");
    let board: Value = serde_json::from_str(&stored).expect("the canvas is JSON");
    let card = board["nodes"]
        .as_array()
        .expect("a list")
        .iter()
        .find(|node| node["id"] == "f1")
        .expect("the card stays");
    assert_eq!(
        card,
        &json!({ "height": 200, "id": "f1", "type": "withheld", "width": 300, "x": 400, "y": 0 })
    );
    assert!(!stored.contains("\"file\": \"10 Garden/Compost basics.md\""));
    let entry = setup.entry_of(BOARD).expect("the entry stays");
    assert_eq!(
        entry["links"],
        json!([{ "link": "Compost basics", "path": COMPOST }])
    );
    assert_eq!(entry["lastPublished"], TIME);
    // A plan without paths has nothing left to update.
    assert!(!strings(&setup.plan(&[])["plan"]["update"]).contains(&BOARD.to_owned()));
}

#[test]
fn a_takedown_of_a_note_withholds_its_card_when_the_canvas_is_gone_from_the_vault() {
    let setup = set_up();
    setup.apply(&setup.plan(&[BOARD, COMPOST]), TIME);
    fs::remove_file(setup.vault.join(BOARD)).expect("the canvas can go");

    setup.takedown(COMPOST);

    let stored = fs::read_to_string(setup.copy.join("canvases").join(BOARD))
        .expect("the cleaned canvas stays");
    assert!(stored.contains("\"id\": \"f1\""));
    assert!(!stored.contains("\"file\": \"10 Garden/Compost basics.md\""));
    assert!(!stored.contains("#Compost basics"));
}

#[test]
fn the_command_line_selects_a_canvas_by_its_path_and_refuses_one_of_a_denied_folder() {
    let setup = set_up();
    let denied = "90 Locked Shed/Secret board.canvas";
    fs::write(setup.vault.join(denied), "{\"nodes\":[],\"edges\":[]}").expect("a canvas");

    let planned = setup.json_of(&["plan", &format!("--include={BOARD}")]);
    assert_eq!(strings(&planned["plan"]["publish"]), [BOARD]);
    let output = setup.run(&["plan", &format!("--include={denied}")]);
    assert!(!output.status.success());
    assert!(
        errors_of(&output).contains("deny list"),
        "{}",
        errors_of(&output)
    );
}

#[test]
fn the_mcp_server_selects_a_canvas_by_its_path_and_refuses_one_of_a_denied_folder() {
    let setup = set_up();
    let denied = "90 Locked Shed/Secret board.canvas";
    fs::write(setup.vault.join(denied), "{\"nodes\":[],\"edges\":[]}").expect("a canvas");
    let call = |id: u32, include: &str| {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": "plan", "arguments": { "include": [include] } }
        })
        .to_string()
    };
    let input = [
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" } } })
        .to_string(),
        call(1, BOARD),
        call(2, denied),
    ]
    .join("\n")
        + "\n";
    let mut child = support::program()
        .arg("mcp")
        .arg("--vault")
        .arg(&setup.vault)
        .arg("--content-store")
        .arg(&setup.copy)
        .arg("--attachment-storage")
        .arg(setup.stores.attachment_storage())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("the program starts");
    {
        use std::io::Write as _;
        let mut stdin = child.stdin.take().expect("a standard input");
        stdin
            .write_all(input.as_bytes())
            .expect("the input is written");
    }
    let output = child.wait_with_output().expect("the program ends");
    let answers: Vec<Value> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).expect("an answer is JSON"))
        .collect();
    let answer = |id: u32| {
        answers
            .iter()
            .find(|one| one["id"] == id)
            .unwrap_or_else(|| panic!("no answer {id}: {}", errors_of(&output)))
            .to_string()
    };
    assert!(answer(1).contains(BOARD), "{}", answer(1));
    assert!(answer(1).contains("withheldCards"), "{}", answer(1));
    assert!(answer(2).contains("deny list"), "{}", answer(2));
}

/// An image that only a canvas uses, whose card is withheld later because the
/// image moves into a folder of the deny list: its key leaves the attachment
/// storage and goes into `withdrawn.json`, as for an image of a note, also when
/// the canvas is held.
#[test]
fn an_image_that_only_a_canvas_uses_is_withdrawn_when_it_comes_under_a_guard() {
    for held in [false, true] {
        let setup = set_up();
        let only = "Attachments/canvas-only.png";
        let board = "Boards/Only image.canvas";
        fs::write(
            setup.vault.join(board),
            format!(
                "{}\n",
                json!({ "nodes": [{ "id": "i1", "type": "file", "file": only,
                    "x": 0, "y": 0, "width": 100, "height": 100 }], "edges": [] })
            ),
        )
        .expect("a canvas");
        let mut bytes = fs::read(setup.vault.join(IMAGE)).expect("the image");
        bytes.extend_from_slice(b"canvas only");
        fs::write(setup.vault.join(only), &bytes).expect("an image");
        let key = sha256_of(&bytes);
        setup.apply(&setup.plan(&[board]), TIME);
        assert!(setup.stores.attachment_storage().join(&key).exists());

        fs::rename(
            setup.vault.join(only),
            setup.vault.join("90 Locked Shed/canvas-only.png"),
        )
        .expect("the image can move");
        let planned = if held {
            setup.json_of(&[
                "plan",
                &format!("--hold={board}"),
                &format!("--accept={board}"),
            ])
        } else {
            // The canvas loses a file under a guard (guardedAttachments), as
            // a note does: the command line names it in accept.
            setup.json_of(&["plan", &format!("--accept={board}")])
        };
        setup.apply(&planned, LATER);

        assert!(
            !setup.stores.attachment_storage().join(&key).exists(),
            "{held}"
        );
        let withdrawn =
            fs::read_to_string(setup.copy.join("withdrawn.json")).expect("the withdrawn keys");
        assert!(withdrawn.contains(&key), "{held}");
        let stored = fs::read_to_string(setup.copy.join("canvases").join(board))
            .expect("the cleaned canvas");
        assert!(!stored.contains(only), "{held}");
        let entry = setup.entry_of(board).expect("the entry").to_string();
        assert!(!entry.contains(&key), "{held}");
    }
}

/// The SHA-256 of bytes, in small hexadecimal digits.
fn sha256_of(bytes: &[u8]) -> String {
    use sha2::Digest as _;
    use std::fmt::Write as _;
    sha2::Sha256::digest(bytes)
        .iter()
        .fold(String::new(), |mut text, byte| {
            let _ = write!(text, "{byte:02x}");
            text
        })
}
