//! The technical updates, the renames and the fingerprints of a canvas
//! (issue 163), as sequences of runs of the program on a copy of the fixture
//! vault. After each run the content store holds nothing of a note that is
//! not published. The same sequences run in the TypeScript tool
//! (`apps/plugin/src/publishing/canvas-updates.spec.ts`), and
//! `parity/canvas-updates.spec.ts` compares the two.

mod support;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Output;

use serde_json::{Value, json};

use support::{TestStores, text};

const BOARD: &str = "Boards/One.canvas";
const SECOND: &str = "Boards/Two.canvas";
const COMPOST: &str = "10 Garden/Compost basics.md";
const TRELLIS: &str = "10 Garden/Bean trellis.md";
const HEAD: &str = "Private heading of compost";
const JOURNAL: &str = ".obsidian/plugins/dsebastien-vault-publish/renames/0123456789abcdef.jsonl";

fn at(day: u32) -> String {
    format!("2031-04-{day:02}T08:00:00Z")
}

fn card(id: &str, file: &str, subpath: Option<&str>) -> Value {
    let mut node = json!({ "id": id, "type": "file", "file": file, "x": 0, "y": 0, "width": 100, "height": 100 });
    if let Some(subpath) = subpath {
        node["subpath"] = json!(subpath);
    }
    node
}

fn text_card(id: &str, words: &str) -> Value {
    json!({ "id": id, "type": "text", "text": words, "x": 0, "y": 0, "width": 100, "height": 100 })
}

fn board(nodes: &[Value]) -> String {
    json!({ "nodes": nodes, "edges": [] }).to_string()
}

struct Setup {
    stores: TestStores,
    vault: PathBuf,
    copy: PathBuf,
}

fn set_up(files: &[(&str, String)]) -> Setup {
    let stores = TestStores::new();
    let vault = stores.copy_fixture_vault();
    for (path, content) in files {
        write(&vault, path, content);
    }
    let copy = stores.make_content_store_copy();
    Setup {
        stores,
        vault,
        copy,
    }
}

fn write(vault: &Path, path: &str, content: &str) {
    let file = vault.join(path);
    fs::create_dir_all(file.parent().expect("a file has a folder")).expect("the folder is made");
    fs::write(file, content).expect("the file is written");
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
    fn run(&self, arguments: &[String]) -> Output {
        support::program()
            .args(arguments)
            .arg("--vault")
            .arg(&self.vault)
            .arg("--content-store")
            .arg(&self.copy)
            .output()
            .expect("the program starts")
    }

    /// The plan of a selection: `--include=`, `--hold=`, `--remove=`,
    /// `--accept=` arguments, and `--pair <from> <to>`.
    fn try_plan(&self, selection: &[String]) -> Output {
        let mut arguments = vec!["plan".to_owned()];
        arguments.extend(selection.iter().cloned());
        self.run(&arguments)
    }

    fn plan(&self, selection: &[String]) -> Value {
        let output = self.try_plan(selection);
        assert!(output.status.success(), "{}", errors_of(&output));
        serde_json::from_slice(&output.stdout).expect("the plan is JSON")
    }

    fn publish(&self, selection: &[String], day: u32) -> (Value, Value) {
        let (planned, output) = self.publish_output(selection, day);
        assert!(output.status.success(), "{}", errors_of(&output));
        let report = serde_json::from_slice(&output.stdout).expect("the report is JSON");
        (planned, report)
    }

    /// A publication that may leave a note out: the program then exits with
    /// a failure and still writes its report.
    fn publish_output(&self, selection: &[String], day: u32) -> (Value, Output) {
        let planned = self.plan(selection);
        let id = planned["id"]
            .as_str()
            .expect("the plan has an id")
            .to_owned();
        let output = self.run(&[
            "publish".to_owned(),
            "--plan".to_owned(),
            id,
            "--time".to_owned(),
            at(day),
            "--attachment-storage".to_owned(),
            text(self.stores.attachment_storage()).to_owned(),
            "--no-deploy".to_owned(),
        ]);
        (planned, output)
    }

    fn unpublish(&self, path: &str, day: u32) {
        let output = self.run(&[
            "unpublish".to_owned(),
            format!("--path={path}"),
            "--time".to_owned(),
            at(day),
            "--attachment-storage".to_owned(),
            text(self.stores.attachment_storage()).to_owned(),
            "--no-deploy".to_owned(),
        ]);
        assert!(output.status.success(), "{}", errors_of(&output));
    }

    /// The kinds of the nodes of a stored canvas, with the file of a shown card.
    fn cards_of(&self, path: &str) -> Vec<String> {
        let Ok(stored) = fs::read_to_string(self.copy.join("canvases").join(path)) else {
            return Vec::new();
        };
        let value: Value = serde_json::from_str(&stored).expect("the canvas is JSON");
        value["nodes"]
            .as_array()
            .expect("a list")
            .iter()
            .map(|node| match node["file"].as_str() {
                Some(file) => format!("file {file}"),
                None => node["type"].as_str().expect("a type").to_owned(),
            })
            .collect()
    }

    /// Every stored cleaned canvas, as one text.
    fn stored_canvases(&self) -> String {
        files_of(&self.copy)
            .iter()
            .filter(|name| name.starts_with("canvases/"))
            .map(|name| fs::read_to_string(self.copy.join(name)).expect("a text"))
            .collect()
    }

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

    fn journal_line(&self, from: &str, to: &str, day: u32) {
        let file = self.vault.join(JOURNAL);
        fs::create_dir_all(file.parent().expect("a folder")).expect("the folder is made");
        let mut lines = fs::read_to_string(&file).unwrap_or_default();
        lines.push_str(
            &json!({ "from": from, "kind": "note", "time": at(day), "to": to }).to_string(),
        );
        lines.push('\n');
        fs::write(file, lines).expect("the journal is written");
    }

    fn move_file(&self, from: &str, to: &str) {
        let target = self.vault.join(to);
        fs::create_dir_all(target.parent().expect("a folder")).expect("the folder is made");
        fs::rename(self.vault.join(from), target).expect("the file moves");
    }
}

fn include(paths: &[&str]) -> Vec<String> {
    paths
        .iter()
        .map(|path| format!("--include={path}"))
        .collect()
}

#[test]
fn a_card_of_a_canvas_follows_the_state_of_that_canvas() {
    let setup = set_up(&[
        (BOARD, board(&[card("a", SECOND, None)])),
        (SECOND, board(&[text_card("t", "words")])),
    ]);
    setup.publish(&include(&[BOARD]), 1);
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);

    let (second, _) = setup.publish(&include(&[SECOND]), 2);
    assert_eq!(strings(&second["plan"]["update"]), Vec::<String>::new());
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);
    let (third, _) = setup.publish(&[], 3);
    assert_eq!(strings(&third["plan"]["update"]), [BOARD]);
    assert_eq!(setup.cards_of(BOARD), [format!("file {SECOND}")]);

    setup.unpublish(SECOND, 4);
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);
    assert_eq!(
        strings(&setup.plan(&[])["plan"]["update"]),
        Vec::<String>::new()
    );
}

#[test]
fn a_card_whose_note_a_text_card_also_links_to_when_the_note_leaves_this_vault() {
    let setup = set_up(&[(
        BOARD,
        board(&[
            card("a", COMPOST, Some(&format!("#{HEAD}"))),
            text_card("t", &format!("[[{COMPOST}]]")),
        ]),
    )]);
    setup.publish(&include(&[BOARD, COMPOST]), 1);
    fs::remove_file(setup.vault.join(COMPOST)).expect("the note goes");

    let (second, _) = setup.publish(&[], 2);

    assert_eq!(strings(&second["plan"]["update"]), [BOARD]);
    assert_eq!(setup.cards_of(BOARD), ["withheld", "text"]);
    assert_eq!(
        strings(&setup.plan(&[])["plan"]["update"]),
        Vec::<String>::new()
    );
}

#[test]
fn a_hold_keeps_the_technical_update_out() {
    let setup = set_up(&[
        (BOARD, board(&[card("a", SECOND, None)])),
        (SECOND, board(&[text_card("t", "words")])),
    ]);
    setup.publish(&include(&[BOARD]), 1);
    setup.publish(&include(&[SECOND]), 2);

    let (held, _) = setup.publish(&[format!("--hold={BOARD}")], 3);

    assert_eq!(strings(&held["plan"]["update"]), Vec::<String>::new());
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);
}

#[test]
fn a_canvas_that_is_no_longer_json_is_held_and_a_removal_still_rewrites_it() {
    let setup = set_up(&[(
        BOARD,
        board(&[
            card("a", COMPOST, Some(&format!("#{HEAD}"))),
            card("b", TRELLIS, None),
        ]),
    )]);
    setup.publish(&include(&[BOARD, COMPOST]), 1);
    setup.publish(&include(&[TRELLIS]), 2);
    write(&setup.vault, BOARD, "{\"nodes\": [");

    let (third, _) = setup.publish(&[format!("--remove={COMPOST}")], 3);

    assert_eq!(third["heldCanvases"][0]["path"], BOARD);
    assert_eq!(strings(&third["plan"]["update"]), Vec::<String>::new());
    assert_eq!(setup.cards_of(BOARD), ["withheld", "withheld"]);
    assert!(!setup.stored_canvases().contains("Compost"));
}

#[test]
fn an_unpublished_canvas_keeps_no_item_of_links_and_attachments_in_its_entry() {
    let setup = set_up(&[(
        BOARD,
        board(&[
            card("a", COMPOST, Some(&format!("#{HEAD}"))),
            card("b", "Attachments/garden-plan.png", None),
            text_card("t", &format!("[[{TRELLIS}]]")),
        ]),
    )]);
    setup.publish(&include(&[BOARD, COMPOST]), 1);
    assert_ne!(
        setup.entry_of(BOARD).expect("the entry")["attachments"],
        json!([])
    );

    setup.unpublish(BOARD, 2);

    let entry = setup.entry_of(BOARD).expect("the entry");
    assert_eq!(entry["state"], "unpublished");
    assert_eq!(entry["links"], json!([]));
    assert_eq!(entry["attachments"], json!([]));
}

#[test]
fn an_older_canvas_is_not_taken_by_a_plan_without_paths_only_by_its_path() {
    let first = board(&[text_card("t", "first")]);
    let setup = set_up(&[(BOARD, first.clone())]);
    setup.publish(&include(&[BOARD]), 1);
    write(&setup.vault, BOARD, &board(&[text_card("t", "second")]));
    setup.publish(&[], 2);
    let entry = setup.entry_of(BOARD).expect("the entry");
    assert_eq!(
        entry["fingerprints"]["hashes"]
            .as_array()
            .expect("a list")
            .len(),
        2
    );

    write(&setup.vault, BOARD, &first);

    assert_eq!(
        strings(&setup.plan(&[])["plan"]["update"]),
        Vec::<String>::new()
    );
    assert_eq!(
        strings(&setup.plan(&include(&[BOARD]))["plan"]["update"]),
        [BOARD]
    );
}

#[test]
fn a_line_of_the_journal_moves_the_canvas_with_its_former_path() {
    let setup = set_up(&[(BOARD, board(&[text_card("t", "words")]))]);
    setup.publish(&include(&[BOARD]), 1);
    let moved = "Elsewhere/Moved.canvas";
    setup.move_file(BOARD, moved);
    setup.journal_line(BOARD, moved, 2);

    let (second, _) = setup.publish(&[], 3);

    assert_eq!(
        second["plan"]["move"],
        json!([{ "from": BOARD, "to": moved }])
    );
    assert_eq!(setup.cards_of(moved), ["text"]);
    assert_eq!(setup.cards_of(BOARD), Vec::<String>::new());
    assert_eq!(
        setup.entry_of(moved).expect("the entry")["formerPaths"],
        json!([{ "path": BOARD, "time": at(2) }])
    );
}

#[test]
fn a_pairing_moves_a_canvas_and_never_pairs_a_canvas_with_a_note() {
    let setup = set_up(&[(BOARD, board(&[text_card("t", "words")]))]);
    setup.publish(&include(&[BOARD]), 1);
    let moved = "Elsewhere/Moved.canvas";
    setup.move_file(BOARD, moved);

    let refused = setup.try_plan(&["--pair".to_owned(), BOARD.to_owned(), TRELLIS.to_owned()]);
    assert!(!refused.status.success());
    assert!(errors_of(&refused).contains("a pairing pairs two notes or two canvases"));
    let (second, _) = setup.publish(
        &["--pair".to_owned(), BOARD.to_owned(), moved.to_owned()],
        2,
    );

    assert_eq!(
        second["plan"]["move"],
        json!([{ "from": BOARD, "to": moved }])
    );
    assert_eq!(
        setup.entry_of(moved).expect("the entry")["formerPaths"],
        json!([{ "path": BOARD, "time": at(2) }])
    );
}

#[test]
fn a_rename_of_a_note_of_a_card_leaves_no_old_path_and_the_card_shows_the_new_one() {
    let setup = set_up(&[(
        BOARD,
        board(&[card("a", COMPOST, Some(&format!("#{HEAD}")))]),
    )]);
    setup.publish(&include(&[BOARD, COMPOST]), 1);
    let moved = "10 Garden/Compost renamed.md";
    setup.move_file(COMPOST, moved);
    setup.journal_line(COMPOST, moved, 2);

    setup.publish(&[], 3);
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);
    write(
        &setup.vault,
        BOARD,
        &board(&[card("a", moved, Some(&format!("#{HEAD}")))]),
    );
    setup.publish(&[], 4);

    assert_eq!(setup.cards_of(BOARD), [format!("file {moved}")]);
    assert!(!setup.stored_canvases().contains("basics"));
}

#[test]
fn a_note_of_the_plan_that_the_run_leaves_out_is_not_shown_by_a_canvas_of_the_same_run() {
    let setup = set_up(&[(
        BOARD,
        board(&[card("a", COMPOST, Some(&format!("#{HEAD}")))]),
    )]);
    // A file in the place of the folder of the note: its cleaned note cannot
    // be written.
    fs::create_dir_all(setup.copy.join("notes")).expect("the folder is made");
    fs::write(
        setup.copy.join("notes/10 Garden"),
        "A file in the place of a folder\n",
    )
    .expect("the file is written");

    let (_, output) = setup.publish_output(&include(&[BOARD, COMPOST]), 1);
    let report: Value = serde_json::from_slice(&output.stdout).expect("the report is JSON");

    assert_eq!(report["failed"][0]["path"], COMPOST);
    assert_eq!(strings(&report["published"]), [BOARD]);
    assert_eq!(setup.cards_of(BOARD), ["withheld"]);
    assert!(!setup.stored_canvases().contains("Compost"));
    assert!(
        !setup
            .entry_of(BOARD)
            .expect("the entry")
            .to_string()
            .contains("Compost")
    );
}

// Issue 163: a line of the journal for a canvas moves its entry of the list
// of ignored paths, so a renamed canvas stays under its guard.

const DENY: [&str; 2] = ["80 Templates", "90 Locked Shed"];
const SHED: &str = "Atk/Shed plan.canvas";
const BARN: &str = "Atk/Barn plan.canvas";
const SECRET: &str = "Shed secret words";

fn guarded(paths: &[&str]) -> Setup {
    let files: Vec<(&str, String)> = paths
        .iter()
        .map(|path| (*path, board(&[text_card("t", SECRET)])))
        .collect();
    set_up(&files)
}

impl Setup {
    /// The author writes the list by hand: a sealed commit, pushed.
    fn configure(&self, ignored: &[&str]) {
        let value = json!({ "denyList": DENY, "ignoredPaths": ignored });
        fs::write(self.copy.join("configuration.json"), value.to_string())
            .expect("the configuration is written");
        let copy = text(&self.copy);
        support::git(&["-C", copy, "add", "--", "configuration.json"]);
        support::git(&["-C", copy, "commit", "--quiet", "--message", "By hand"]);
        support::git(&["-C", copy, "push", "--quiet", "origin", "HEAD:main"]);
    }

    /// A rename in Obsidian: the file moves, and the journal gets its line.
    fn rename_canvas(&self, from: &str, to: &str) {
        self.move_file(from, to);
        self.journal_line(from, to, 2);
    }

    fn refused_with(&self, selection: &[String], says: &str) {
        let output = self.try_plan(selection);
        assert!(!output.status.success(), "the plan must stop");
        assert!(errors_of(&output).contains(says), "{}", errors_of(&output));
    }

    fn on_the_list(&self, path: &str) {
        self.refused_with(
            &include(&[path]),
            &format!("\"{path}\" is on the ignored paths of the configuration"),
        );
    }

    fn ignored_paths(&self) -> Value {
        let stored = fs::read_to_string(self.copy.join("configuration.json")).expect("a text");
        serde_json::from_str::<Value>(&stored).expect("JSON")["ignoredPaths"].clone()
    }

    /// No file of the content store names or holds the canvas.
    fn holds_nothing_of_the_shed(&self) {
        for name in files_of(&self.copy) {
            assert!(!name.contains("Shed plan"), "{name}");
            if name != "configuration.json" && name != "edits.json" {
                let stored = fs::read_to_string(self.copy.join(&name)).unwrap_or_default();
                assert!(!stored.contains(SECRET), "{name}");
                assert!(!stored.contains("Shed plan"), "{name}");
            }
        }
    }
}

#[test]
fn a_canvas_on_the_list_renamed_while_it_is_published_stays_under_its_guard() {
    let setup = guarded(&[SHED]);
    setup.publish(&include(&[SHED, COMPOST]), 1);
    setup.configure(&[SHED]);
    let moved = "Atk/Moved/Shed plan.canvas";
    setup.rename_canvas(SHED, moved);

    setup.on_the_list(moved);
    let mut selection = vec![format!("--accept={SHED}")];
    selection.extend(include(&[]));
    let (planned, _) = setup.publish(&selection, 3);

    assert_eq!(planned["plan"]["forcedRemove"], json!([SHED]));
    assert_eq!(planned["plan"]["move"], json!([]));
    assert_eq!(setup.ignored_paths(), json!([moved]));
    setup.holds_nothing_of_the_shed();
}

#[test]
fn a_canvas_on_the_list_renamed_while_it_is_not_published_then_into_a_denied_folder() {
    let setup = guarded(&[SHED]);
    setup.configure(&[SHED]);
    let moved = "Atk/Moved/Shed plan.canvas";
    setup.rename_canvas(SHED, moved);
    setup.on_the_list(moved);
    let locked = "90 Locked Shed/Shed plan.canvas";
    setup.rename_canvas(moved, locked);

    setup.publish(&include(&[COMPOST]), 3);

    assert_eq!(setup.ignored_paths(), json!([locked]));
    setup.holds_nothing_of_the_shed();
}

#[test]
fn two_canvases_on_the_list_that_swap_their_names_stay_under_their_guards() {
    let setup = guarded(&[SHED, BARN]);
    setup.configure(&[SHED, BARN]);
    let swap = "Atk/Swap.canvas";
    setup.rename_canvas(SHED, swap);
    setup.rename_canvas(BARN, SHED);
    setup.rename_canvas(swap, BARN);

    setup.on_the_list(SHED);
    setup.on_the_list(BARN);
    setup.publish(&include(&[COMPOST]), 3);

    assert_eq!(setup.ignored_paths(), json!([SHED, BARN]));
}

#[test]
fn a_rename_onto_a_path_that_is_already_on_the_list_gives_no_second_entry() {
    let setup = guarded(&[SHED, BARN]);
    setup.configure(&[SHED, BARN]);
    fs::remove_file(setup.vault.join(BARN)).expect("the file is deleted");
    setup.rename_canvas(SHED, BARN);

    setup.publish(&include(&[COMPOST]), 3);

    assert_eq!(setup.ignored_paths(), json!([BARN]));
}

#[test]
fn a_rename_that_no_line_holds_stops_every_run() {
    let setup = guarded(&[SHED]);
    setup.configure(&[SHED]);
    let moved = "Atk/Moved/Shed plan.canvas";
    setup.move_file(SHED, moved);

    let unnamed = format!("the ignored paths name \"{SHED}\", which is not a canvas of the vault");
    setup.refused_with(&[], &unnamed);
    setup.refused_with(&include(&[moved]), &unnamed);
    setup.holds_nothing_of_the_shed();
}
