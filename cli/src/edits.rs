//! The edits of the guards (issue 42, decisions of the author R69): the log
//! `edits.json` of the content store, with the proposals that only the author
//! confirms. The rules are in `documentation/Canonical Form.md`, section "The
//! edits of the guards". The TypeScript twin is
//! `apps/plugin/src/publishing/edits.ts`. Change both in the same commit.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::canonical::to_canonical_json;
use crate::configuration::{is_property_name, is_topic_tag, is_vault_path};
use crate::glob::is_name_pattern;
use crate::hash::sha256_hex;
use crate::json::parse_json;
use crate::manifest::whole_number;
use crate::note_types::is_canonical_name;
use crate::tool::{FACES, is_canonical_time, is_one_line};

/// The path of the log in the content store.
pub const EDITS_FILE: &str = "edits.json";

/// The edits of the guards. `deny` and `ignore` make the tool stricter,
/// `allow` and `unignore` make it looser. `noindex` and `index` edit the
/// noindex folders (R114): they change the signals of the next deploy only.
/// `topic`, `untopic` and `raise` edit the home topics (R153): they change the
/// home page of the next deploy only. `pattern` and `unpattern` edit the name
/// patterns (R175): guards, as the deny list is. `type` and `untype` edit the
/// excluded note types (R176): guards too. `thirdparty` and `unthirdparty`
/// edit the third-party note types (R179): they change the content class of
/// the pages of the next deploy only, and so do `reserved` and `unreserved`,
/// the edits of the all-rights-reserved note types (R182). `hide` and `show`
/// edit the private properties (R218): they change what the pages of the next
/// deploy show. The command line program has no command for these six: the
/// cards of the publication center write them, and the program reads and
/// checks them in the log.
pub const ACTIONS: [&str; 19] = [
    "deny",
    "allow",
    "ignore",
    "unignore",
    "noindex",
    "index",
    "topic",
    "untopic",
    "raise",
    "pattern",
    "unpattern",
    "type",
    "untype",
    "thirdparty",
    "unthirdparty",
    "reserved",
    "unreserved",
    "hide",
    "show",
];

/// The actions as a text for a message: `deny, allow and ignore`, or `deny,
/// allow or ignore` (the last one with `or`).
pub fn actions_text(last: &str) -> String {
    let (head, tail) = ACTIONS.split_at(ACTIONS.len() - 1);
    format!("{} {last} {}", head.join(", "), tail[0])
}

/// The states of an event.
const STATES: [&str; 4] = ["applied", "proposed", "confirmed", "rejected"];

/// The keys that an event can have.
const EVENT_KEYS: [&str; 10] = [
    "action", "affects", "device", "face", "id", "path", "proposal", "removes", "state", "time",
];

/// True when the action is always a proposal from this face: an `allow`, an
/// `unpattern` (R175), an `untype` (R176) and an `unignore` from every face (R69,
/// decision 1), and an `index` of an agent, the face `mcp-server` (R114, decision 2).
pub fn is_always_proposed(action: &str, face: &str) -> bool {
    action == "allow"
        || action == "unignore"
        || action == "unpattern"
        || action == "untype"
        || (action == "index" && face == "mcp-server")
}

/// True when the action edits the list `namePatterns` of the configuration
/// (R175): `pattern` adds a pattern at its end, `unpattern` removes it.
pub fn is_pattern_edit(action: &str) -> bool {
    action == "pattern" || action == "unpattern"
}

/// True when the action edits the list `noindexFolders` of the configuration
/// (R114).
pub fn is_noindex_edit(action: &str) -> bool {
    action == "noindex" || action == "index"
}

/// True when the action edits the list `homeTopics` of the configuration
/// (R153): `topic` adds a tag at its end, `untopic` removes it, and `raise`
/// moves it one place up.
pub fn is_topic_edit(action: &str) -> bool {
    action == "topic" || action == "untopic" || action == "raise"
}

/// True when the action edits the list `excludedNoteTypes` of the
/// configuration (R176): `type` adds a note type at its end, `untype`
/// removes it.
pub fn is_type_edit(action: &str) -> bool {
    action == "type" || action == "untype"
}

/// True when the action edits the list `thirdPartyNoteTypes` of the
/// configuration (R179): `thirdparty` adds a note type at its end,
/// `unthirdparty` removes it.
pub fn is_third_party_edit(action: &str) -> bool {
    action == "thirdparty" || action == "unthirdparty"
}

/// True when the action edits the list `allRightsReservedNoteTypes` of the
/// configuration (R182): `reserved` adds a note type at its end, `unreserved`
/// removes it.
pub fn is_reserved_edit(action: &str) -> bool {
    action == "reserved" || action == "unreserved"
}

/// True when the action edits the list `privateProperties` of the
/// configuration (R218): `hide` adds the name of a property at its end, `show`
/// removes it.
pub fn is_property_edit(action: &str) -> bool {
    action == "hide" || action == "show"
}

/// True when the action names a note, not a folder.
pub fn names_a_note(action: &str) -> bool {
    action == "ignore" || action == "unignore"
}

/// One event of the log. It is never changed and never removed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Event {
    pub action: String,
    /// For `proposed` and `confirmed` of `deny`: the vault paths of the
    /// published entries, not in `removes`, that use an attachment that the
    /// edit puts under the guard, sorted by path. No key when it is empty.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub affects: Vec<String>,
    pub device: String,
    pub face: String,
    pub id: String,
    /// The folder, or the vault path of the note.
    pub path: String,
    /// For `confirmed` and `rejected`: the id of the proposal.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proposal: Option<String>,
    /// For `proposed` and `confirmed`: the vault paths of the manifest entries
    /// that the edit takes away, sorted by path. No key when it is empty.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub removes: Vec<String>,
    pub state: String,
    pub time: String,
}

/// What an event says, without its id.
pub struct EventFacts<'a> {
    pub action: &'a str,
    pub path: &'a str,
    pub state: &'a str,
    pub removes: Vec<String>,
    pub affects: Vec<String>,
    pub time: &'a str,
    pub device: &'a str,
    pub face: &'a str,
}

impl Event {
    /// A new event, with its id: 16 small hexadecimal digits of the SHA-256 of
    /// the event without `id`, in the canonical form.
    ///
    /// # Errors
    ///
    /// The event has no canonical form.
    pub fn new(facts: EventFacts) -> Result<Self, String> {
        let mut event = Self {
            action: facts.action.to_owned(),
            affects: facts.affects,
            device: facts.device.to_owned(),
            face: facts.face.to_owned(),
            id: String::new(),
            path: facts.path.to_owned(),
            proposal: None,
            removes: facts.removes,
            state: facts.state.to_owned(),
            time: facts.time.to_owned(),
        };
        event.id = event_id(&event)?;
        Ok(event)
    }
}

/// The id of an event: 16 small hexadecimal digits of the SHA-256 of the event
/// without `id`, in the canonical form (with its line end).
fn event_id(event: &Event) -> Result<String, String> {
    let mut value = serde_json::to_value(event).map_err(|error| error.to_string())?;
    if let Some(object) = value.as_object_mut() {
        object.remove("id");
    }
    let text = to_canonical_json(&value).map_err(|error| error.to_string())?;
    Ok(sha256_hex(&text)[..16].to_owned())
}

/// The log of the edits of the guards: `edits.json` of the content store.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct EditLog {
    /// The hash of `configuration.json` at the last publication (issue 108):
    /// the plan says when the file changed since, also by hand. No key in a
    /// log that no publication wrote since this key exists.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configuration: Option<String>,
    /// The events, in the order in which they were written.
    pub edits: Vec<Event>,
    /// How many events a publication showed: the plan shows the events after
    /// them.
    pub published: usize,
}

impl EditLog {
    /// The events that no publication showed yet: the plan shows them.
    pub fn since(&self) -> &[Event] {
        &self.edits[self.published.min(self.edits.len())..]
    }

    /// The open proposals: each `proposed` event that no later event confirms
    /// or rejects, in the order of the log. A decision decides the last open
    /// proposal with its id: an equal proposal can come again after a
    /// decision, with the same id.
    pub fn open_proposals(&self) -> Vec<Event> {
        let mut open: BTreeMap<&str, usize> = BTreeMap::new();
        for (place, event) in self.edits.iter().enumerate() {
            if event.state == "proposed" {
                open.insert(&event.id, place);
            } else if let Some(proposal) = &event.proposal {
                open.remove(proposal.as_str());
            }
        }
        let kept: BTreeSet<usize> = open.into_values().collect();
        self.edits
            .iter()
            .enumerate()
            .filter(|(place, _)| kept.contains(place))
            .map(|(_, event)| event.clone())
            .collect()
    }

    /// The log with one more event.
    pub fn with_event(&self, event: Event) -> Self {
        let mut log = self.clone();
        log.edits.push(event);
        log
    }

    /// The log after a publication that showed these events: `published` is
    /// raised by their number.
    pub fn shown(&self, count: usize) -> Self {
        Self {
            configuration: self.configuration.clone(),
            edits: self.edits.clone(),
            published: self.published + count,
        }
    }

    /// True when `configuration.json`, whose hash is `hash`, is not the file
    /// of the last publication (issue 108): an edit by hand, or an edit of
    /// the tool on top of one. False for a log with no such hash.
    pub fn configuration_changed(&self, hash: &str) -> bool {
        self.configuration
            .as_deref()
            .is_some_and(|configuration| configuration != hash)
    }

    /// The log that a publication writes, or `None` when it writes none: the
    /// events of the plan (`shown`) are marked as shown, and `configuration`
    /// is the hash of the configuration that the plan read (issue 108). A log
    /// with no hash yet gets one only with a commit that the publication
    /// makes anyway (`commits`): an empty plan still commits nothing.
    pub fn after_publication(&self, shown: usize, hash: &str, commits: bool) -> Option<Self> {
        let unchanged = self
            .configuration
            .as_deref()
            .map_or(!commits, |configuration| configuration == hash);
        if shown == 0 && unchanged {
            return None;
        }
        let mut log = self.shown(shown);
        log.configuration = Some(hash.to_owned());
        Some(log)
    }

    /// The log that a publication writes: the log of `after_publication`,
    /// with the events of the run at its end (R173): an applied `deny` of
    /// each folder that the rename journals moved out of the deny list. No
    /// plan showed them, so the next plan shows them.
    pub fn after_publication_with(
        &self,
        shown: usize,
        hash: &str,
        commits: bool,
        events: &[Event],
    ) -> Option<Self> {
        let after = self.after_publication(shown, hash, commits);
        if events.is_empty() {
            return after;
        }
        let mut log = after.unwrap_or_else(|| {
            let mut log = self.shown(shown);
            log.configuration = Some(hash.to_owned());
            log
        });
        log.edits.extend(events.iter().cloned());
        Some(log)
    }

    /// The log after an edit of the tool that writes the configuration
    /// (issue 108): the hash follows the edit when the file was the one of
    /// the last publication, so the plan shows the event and not a change by
    /// hand; else it stays, and the change by hand stays visible.
    pub fn with_configuration(&self, before: &str, after: &str) -> Self {
        let mut log = self.clone();
        if log.configuration.as_deref() == Some(before) {
            log.configuration = Some(after.to_owned());
        }
        log
    }

    /// The text of the file, in the canonical form.
    ///
    /// # Errors
    ///
    /// The log has no canonical form.
    pub fn text(&self) -> Result<String, String> {
        let value = serde_json::to_value(self).map_err(|error| error.to_string())?;
        to_canonical_json(&value).map_err(|error| error.to_string())
    }
}

/// The message of a log that is not valid: it names the file.
fn not_valid(reason: &str) -> String {
    format!(
        "{EDITS_FILE} of the content store is not valid: {reason}. No run is possible until it is corrected"
    )
}

/// True when the text has the form of the id of an event: 16 small
/// hexadecimal digits.
fn is_event_id(text: &str) -> bool {
    text.len() == 16
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A text of an object, or `None`.
fn text_of<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

/// The list `removes` of an event: vault paths, sorted, each one time, of a
/// proposed or a confirmed edit. No key is an empty list. `Err` with the
/// reason.
fn removes_of(value: Option<&Value>, action: &str, state: &str) -> Result<Vec<String>, String> {
    let Some(list) = value else {
        return Ok(Vec::new());
    };
    // A change of the noindex folders takes no entry away (R114).
    if is_noindex_edit(action) {
        return Err(
            "has a list \"removes\", which an edit of the noindex folders never has".to_owned(),
        );
    }
    // Nor does a change of the home topics (R153).
    if is_topic_edit(action) {
        return Err(
            "has a list \"removes\", which an edit of the home topics never has".to_owned(),
        );
    }
    // Nor does a change of the third-party note types (R179).
    if is_third_party_edit(action) {
        return Err(
            "has a list \"removes\", which an edit of the third-party note types never has"
                .to_owned(),
        );
    }
    // Nor does a change of the all-rights-reserved note types (R182).
    if is_reserved_edit(action) {
        return Err(
            "has a list \"removes\", which an edit of the all-rights-reserved note types never has"
                .to_owned(),
        );
    }
    // Nor does a change of the private properties (R218).
    if is_property_edit(action) {
        return Err(
            "has a list \"removes\", which an edit of the private properties never has".to_owned(),
        );
    }
    if state != "proposed" && state != "confirmed" {
        return Err(
            "has a list \"removes\", which only a proposal and a confirmation have".to_owned(),
        );
    }
    paths_of(list, "removes")
}

/// The list `affects` of an event: vault paths, sorted, each one time, of a
/// `deny` that is proposed or confirmed. No key is an empty list. `Err` with
/// the reason.
fn affects_of(value: Option<&Value>, action: &str, state: &str) -> Result<Vec<String>, String> {
    let Some(list) = value else {
        return Ok(Vec::new());
    };
    if action != "deny" || (state != "proposed" && state != "confirmed") {
        return Err(
            "has a list \"affects\", which only a deny that is a proposal or a confirmation has"
                .to_owned(),
        );
    }
    paths_of(list, "affects")
}

/// A list of vault paths, sorted, each one time, and not empty.
fn paths_of(list: &Value, key: &str) -> Result<Vec<String>, String> {
    list.as_array()
        .and_then(|items| {
            items
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<String>>>()
        })
        .filter(|paths| {
            !paths.is_empty()
                && paths.windows(2).all(|pair| pair[0] < pair[1])
                && paths.iter().all(|path| is_vault_path(path))
        })
        .ok_or_else(|| {
            format!("has a list \"{key}\" that is not vault paths, each one time, sorted")
        })
}

/// The reason that refuses an event that applied, but is always a proposal
/// from its face.
fn always_proposed(action: &str, face: &str) -> String {
    if action == "index" {
        format!(
            "is an index that applied from the face {face}, but an index of an agent is always a proposal"
        )
    } else {
        format!("is an {action} that applied, but such an edit is always a proposal")
    }
}

/// Why the path of an event is wrong for its action, or `None`.
fn path_refusal(action: &str, path: &str) -> Option<&'static str> {
    // Letter case is never ignored in the logic.
    #[allow(clippy::case_sensitive_file_extension_comparisons)]
    let is_note = path.ends_with(".md") || path.ends_with(".canvas");
    if is_topic_edit(action) {
        // An edit of the home topics names a tag (R153).
        (!is_topic_tag(path)).then_some("has a path that is not a tag of the home topics")
    } else if is_pattern_edit(action) {
        // An edit of the name patterns names a pattern (R175).
        (!is_name_pattern(path))
            .then_some("has a path that is not a name pattern: it is empty or has a \"/\"")
    } else if is_type_edit(action) || is_third_party_edit(action) || is_reserved_edit(action) {
        // An edit of the excluded note types or of a list of a content class
        // names a note type (R176, R179, R182).
        (!is_canonical_name(path)).then_some("has a path that is not the name of a note type")
    } else if is_property_edit(action) {
        // An edit of the private properties names a property (R218).
        (!is_property_name(path)).then_some("has a path that is not the name of a property")
    } else if !is_vault_path(path) || (names_a_note(action) && !is_note) {
        // An ignore and an unignore guard a note, or a canvas by the list of
        // ignored paths (R129).
        Some("has a path that is not the vault path of a folder, of a note or of a canvas")
    } else {
        None
    }
}

/// Reads one event strictly. `Err` with the reason.
fn read_event(value: &Value, place: usize) -> Result<Event, String> {
    let wrong = |what: &str| format!("the event {} {what}", place + 1);
    let object = value.as_object().ok_or_else(|| wrong("is not an object"))?;
    if let Some(other) = object
        .keys()
        .find(|key| !EVENT_KEYS.contains(&key.as_str()))
    {
        return Err(wrong(&format!(
            "has the key \"{other}\", which no event has"
        )));
    }
    let required =
        |key: &str| text_of(object, key).ok_or_else(|| wrong(&format!("has no text \"{key}\"")));
    let action = required("action")?;
    let state = required("state")?;
    let path = required("path")?;
    let face = required("face")?;
    let device = required("device")?;
    let time = required("time")?;
    let id = required("id")?;
    if !ACTIONS.contains(&action) {
        return Err(wrong(&format!(
            "has the action \"{action}\", which is not {}",
            actions_text("or")
        )));
    }
    if !STATES.contains(&state) {
        return Err(wrong(&format!(
            "has the state \"{state}\", which is not applied, proposed, confirmed or rejected"
        )));
    }
    if let Some(why) = path_refusal(action, path) {
        return Err(wrong(why));
    }
    if !FACES.contains(&face) {
        return Err(wrong(&format!(
            "has the face \"{face}\", which is not a face of the tool"
        )));
    }
    if !is_one_line(device) {
        return Err(wrong(
            "has a name of the device that is not one line of text",
        ));
    }
    if !is_canonical_time(time) {
        return Err(wrong(
            "has a time that is not a real date and time in UTC, to the second",
        ));
    }
    if state == "applied" && is_always_proposed(action, face) {
        return Err(wrong(&always_proposed(action, face)));
    }
    let decision = state == "confirmed" || state == "rejected";
    // Only the author decides a proposal, in the view (rule 7).
    if decision && face != "plugin" {
        return Err(wrong(&format!(
            "is a decision of the face \"{face}\": only the author decides a proposal, in the view (the face plugin)"
        )));
    }
    let proposal = match object.get("proposal") {
        None if decision => return Err(wrong("decides no proposal: it has no \"proposal\"")),
        None => None,
        Some(Value::String(proposal)) if decision && is_event_id(proposal) => {
            Some(proposal.clone())
        }
        Some(_) => {
            return Err(wrong(
                "has a \"proposal\" that is not the id of a proposal it decides",
            ));
        }
    };
    let removes = removes_of(object.get("removes"), action, state).map_err(|why| wrong(&why))?;
    let affects = affects_of(object.get("affects"), action, state).map_err(|why| wrong(&why))?;
    if !is_event_id(id) {
        return Err(wrong("has no id of 16 small hexadecimal digits"));
    }
    let event = Event {
        action: action.to_owned(),
        affects,
        device: device.to_owned(),
        face: face.to_owned(),
        id: id.to_owned(),
        path: path.to_owned(),
        proposal,
        removes,
        state: state.to_owned(),
        time: time.to_owned(),
    };
    if event_id(&event)? != id {
        return Err(wrong(&format!(
            "has the id \"{id}\", which is not the hash of the event"
        )));
    }
    Ok(event)
}

/// Reads the log from the text of its file. A content store without the file
/// has no event, and `published` is 0.
///
/// # Errors
///
/// The file is not a valid log: not JSON, not an object with exactly the list
/// `edits` and the whole number `published`, an event that is not valid or
/// whose id is not its hash, `published` above the number of events, or a
/// decision that does not name an earlier proposal that no other event
/// decided. The message names the file.
pub fn parse_edits(text: Option<&str>) -> Result<EditLog, String> {
    let Some(text) = text else {
        return Ok(EditLog::default());
    };
    let value = parse_json(text).map_err(|_| not_valid("it is not JSON"))?;
    let object = value
        .as_object()
        .filter(|object| object.len() == if object.contains_key("configuration") { 3 } else { 2 })
        .ok_or_else(|| {
            not_valid(
                "it must be an object with exactly \"edits\" and \"published\", and \"configuration\" when it has one",
            )
        })?;
    let items = object
        .get("edits")
        .and_then(Value::as_array)
        .ok_or_else(|| not_valid("\"edits\" must be a list of events"))?;
    let published = object
        .get("published")
        .and_then(whole_number)
        .ok_or_else(|| not_valid("\"published\" must be a whole number from 0"))?;
    let configuration = match object.get("configuration") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|text| is_text_hash(text))
                .ok_or_else(|| {
                    not_valid(
                        "\"configuration\" must be \"sha256:\" and 64 small hexadecimal digits",
                    )
                })?
                .to_owned(),
        ),
    };
    let mut edits: Vec<Event> = Vec::new();
    // The proposals that no event decided yet, by their ids.
    let mut open: BTreeMap<String, (String, String)> = BTreeMap::new();
    for (place, item) in items.iter().enumerate() {
        let event = read_event(item, place).map_err(|reason| not_valid(&reason))?;
        if let Some(proposal) = &event.proposal {
            let Some((action, path)) = open.remove(proposal) else {
                return Err(not_valid(&format!(
                    "the event {} decides \"{proposal}\", which is not an earlier proposal that no other event decided",
                    place + 1
                )));
            };
            if action != event.action || path != event.path {
                return Err(not_valid(&format!(
                    "the event {} has another action or path than its proposal",
                    place + 1
                )));
            }
        }
        if event.state == "proposed" {
            open.insert(event.id.clone(), (event.action.clone(), event.path.clone()));
        }
        edits.push(event);
    }
    let published = usize::try_from(published)
        .ok()
        .filter(|published| *published <= edits.len())
        .ok_or_else(|| {
            not_valid(&format!(
                "\"published\" is {published}, above the number of events ({})",
                edits.len()
            ))
        })?;
    Ok(EditLog {
        configuration,
        edits,
        published,
    })
}

/// True when the text has the form of the hash of a text: `sha256:` and 64
/// small hexadecimal digits.
fn is_text_hash(text: &str) -> bool {
    text.strip_prefix("sha256:").is_some_and(|digits| {
        digits.len() == 64
            && digits
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// The event as data, as the file holds it.
///
/// # Errors
///
/// The event has no canonical form.
pub fn event_value(event: &Event) -> Result<Value, String> {
    serde_json::to_value(event).map_err(|error| error.to_string())
}

/// The output of an edit command: its event, in the canonical form.
///
/// # Errors
///
/// The event has no canonical form.
pub fn edit_output(event: &Event) -> Result<String, String> {
    to_canonical_json(&json!({ "edit": event_value(event)? })).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts<'a>(action: &'a str, path: &'a str, state: &'a str, time: &'a str) -> EventFacts<'a> {
        EventFacts {
            action,
            path,
            state,
            removes: Vec::new(),
            affects: Vec::new(),
            time,
            device: "garden-shed",
            face: "mcp-server",
        }
    }

    /// The first event of the shared scenario "the edits of the guards". The
    /// id was computed with `sha256sum`, not with this code.
    fn deny_private() -> Event {
        Event::new(facts("deny", "Private", "applied", "2031-06-01T09:00:00Z"))
            .expect("the event has an id")
    }

    fn proposal() -> Event {
        Event::new(EventFacts {
            removes: vec!["Mixed/Shown.md".to_owned()],
            ..facts("deny", "Mixed", "proposed", "2031-06-01T10:00:00Z")
        })
        .expect("the event has an id")
    }

    /// A decision of the author in the view, as the plugin writes it.
    fn decision(of: &Event, state: &str, time: &str) -> Event {
        let mut event = Event {
            action: of.action.clone(),
            affects: if state == "confirmed" {
                of.affects.clone()
            } else {
                Vec::new()
            },
            device: "garden-shed".to_owned(),
            face: "plugin".to_owned(),
            id: String::new(),
            path: of.path.clone(),
            proposal: Some(of.id.clone()),
            removes: if state == "confirmed" {
                of.removes.clone()
            } else {
                Vec::new()
            },
            state: state.to_owned(),
            time: time.to_owned(),
        };
        event.id = event_id(&event).expect("the event has an id");
        event
    }

    fn log_of(edits: Vec<Event>, published: usize) -> EditLog {
        EditLog {
            configuration: None,
            edits,
            published,
        }
    }

    #[test]
    fn the_id_of_an_event_is_the_hash_of_the_event_without_its_id() {
        assert_eq!(deny_private().id, "34f508006aa66095");
        assert_eq!(proposal().id, "f2acc19e4bd54a30");
        let confirmed = decision(&proposal(), "confirmed", "2031-06-01T15:00:00Z");
        assert_eq!(confirmed.id, "2c98e8dcc4c24a0d");
    }

    #[test]
    fn a_store_without_the_file_has_no_event() {
        assert_eq!(parse_edits(None), Ok(EditLog::default()));
        assert_eq!(
            EditLog::default().text(),
            Ok("{\n  \"edits\": [],\n  \"published\": 0\n}\n".to_owned())
        );
    }

    /// The hash of the configuration at the last publication (issue 108).
    #[test]
    fn the_log_keeps_the_hash_of_the_configuration_at_the_last_publication() {
        let hash = format!("sha256:{}", "a".repeat(64));
        let text = format!("{{\"configuration\":\"{hash}\",\"edits\":[],\"published\":0}}");
        let log = parse_edits(Some(&text)).expect("the log is valid");
        assert_eq!(log.configuration.as_deref(), Some(hash.as_str()));
        assert!(!log.configuration_changed(&hash));
        assert!(log.configuration_changed("sha256:other"));
        assert!(!EditLog::default().configuration_changed(&hash));
        assert_eq!(log.after_publication(0, &hash, true), None);
        assert_eq!(EditLog::default().after_publication(0, &hash, false), None);
        assert!(
            EditLog::default()
                .after_publication(0, &hash, true)
                .is_some()
        );
        let after = log
            .after_publication(0, "sha256:new", false)
            .expect("a new hash is written");
        assert_eq!(after.configuration.as_deref(), Some("sha256:new"));
        assert_eq!(
            log.with_configuration(&hash, "sha256:new").configuration,
            Some("sha256:new".to_owned())
        );
        assert_eq!(
            log.with_configuration("sha256:other", "sha256:new")
                .configuration,
            Some(hash.clone())
        );
        for bad in ["\"sha256:abc\"", "1", "null"] {
            let text = format!("{{\"configuration\":{bad},\"edits\":[],\"published\":0}}");
            assert!(
                parse_edits(Some(&text))
                    .expect_err("the log is not valid")
                    .contains("\"configuration\" must be")
            );
        }
    }

    /// The event of the shared scenario of an image under the new guard. The
    /// id was computed with `sha256sum`, not with this code.
    #[test]
    fn a_deny_that_puts_an_attachment_under_the_guard_names_the_notes_that_use_it() {
        let event = Event::new(EventFacts {
            affects: vec!["Notes/Plan.md".to_owned()],
            ..facts("deny", "Images", "proposed", "2031-08-01T09:00:00Z")
        })
        .expect("the event has an id");
        assert_eq!(event.id, "c74c3c5596b3d560");
        let log = log_of(vec![event.clone()], 0);
        let text = log.text().expect("the log has a canonical form");
        assert!(text.contains("\"affects\": [\n        \"Notes/Plan.md\"\n      ]"));
        assert_eq!(parse_edits(Some(&text)), Ok(log));
        // Only a deny that is a proposal or a confirmation has the list, and
        // the list is sorted, each path one time.
        let with = |action: &str, affects: Vec<&str>| {
            let mut changed = event.clone();
            action.clone_into(&mut changed.action);
            if action == "ignore" {
                "Notes/Plan.md".clone_into(&mut changed.path);
            }
            changed.affects = affects.into_iter().map(str::to_owned).collect();
            changed.id = event_id(&changed).expect("the event has an id");
            text_with(&[event_value(&changed).expect("data")], 0)
        };
        assert!(refusal(&with("ignore", vec!["Notes/Plan.md"])).contains("only a deny"));
        assert!(refusal(&with("deny", vec!["b.md", "a.md"])).contains("\"affects\" that is not"));
        assert!(refusal(&with("deny", vec!["a.md", "a.md"])).contains("\"affects\" that is not"));
    }

    #[test]
    fn the_written_log_is_read_again_as_it_was() {
        let first = proposal();
        let log = log_of(
            vec![
                deny_private(),
                first.clone(),
                decision(&first, "confirmed", "2031-06-01T15:00:00Z"),
            ],
            1,
        );
        let text = log.text().expect("the log has a canonical form");
        assert!(text.contains("\"removes\": [\n        \"Mixed/Shown.md\"\n      ]"));
        assert!(!text.contains("\"proposal\": \"34f"));
        assert_eq!(parse_edits(Some(&text)), Ok(log));
    }

    #[test]
    fn the_open_proposals_are_the_proposals_that_no_event_decided_in_the_order_of_the_log() {
        let first = proposal();
        let second = Event::new(facts("allow", "Locked", "proposed", "2031-06-01T11:00:00Z"))
            .expect("the event has an id");
        let third = Event::new(facts(
            "unignore",
            "Notes/Kept.md",
            "proposed",
            "2031-06-01T14:00:00Z",
        ))
        .expect("the event has an id");
        let log = log_of(
            vec![
                deny_private(),
                first.clone(),
                second.clone(),
                third.clone(),
                decision(&second, "rejected", "2031-06-01T16:00:00Z"),
            ],
            0,
        );
        assert_eq!(log.open_proposals(), [first, third]);
    }

    #[test]
    fn the_plan_shows_the_events_after_the_first_published_ones() {
        let log = log_of(vec![deny_private(), proposal()], 1);
        assert_eq!(log.since(), [proposal()]);
        assert_eq!(log.shown(1).since(), []);
        assert_eq!(log.shown(1).published, 2);
        assert_eq!(log.with_event(deny_private()).since().len(), 2);
    }

    /// The text of a log with these events, in the canonical form.
    fn text_with(edits: &[Value], published: i64) -> String {
        to_canonical_json(&json!({ "edits": edits, "published": published }))
            .expect("the log has a canonical form")
    }

    fn refusal(text: &str) -> String {
        let error = parse_edits(Some(text)).expect_err("the log is refused");
        assert!(
            error.starts_with("edits.json of the content store is not valid"),
            "{error}"
        );
        error
    }

    /// The name patterns (R175): the events of the two edits, as the
    /// TypeScript twin reads them.
    #[test]
    fn the_edits_of_the_name_patterns_name_a_pattern() {
        let pattern = |action: &str, path: &str, state: &str| {
            Event::new(facts(action, path, state, "2031-06-01T12:00:00Z"))
        };
        let events = vec![
            pattern("pattern", "Draft *", "applied").expect("an id"),
            Event::new(EventFacts {
                removes: vec!["Notes/[x] (1).md".to_owned()],
                face: "command-line",
                ..facts("pattern", "[x] (?)", "proposed", "2031-06-01T12:00:00Z")
            })
            .expect("an id"),
            pattern("unpattern", "Draft *", "proposed").expect("an id"),
        ];
        let log = log_of(events, 0);
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(parse_edits(Some(&text)), Ok(log));
        assert!(is_pattern_edit("pattern") && is_pattern_edit("unpattern"));
        assert!(!is_pattern_edit("deny"));
        assert!(!is_always_proposed("pattern", "mcp-server"));
        for face in ["mcp-server", "command-line", "plugin"] {
            assert!(is_always_proposed("unpattern", face));
        }
        let value = |event: &Event| event_value(event).expect("data");
        let slash = pattern("pattern", "Notes/Draft *", "applied").expect("an id");
        assert!(
            refusal(&text_with(&[value(&slash)], 0))
                .contains("has a path that is not a name pattern: it is empty or has a \"/\"")
        );
        let applied = pattern("unpattern", "Draft *", "applied").expect("an id");
        assert!(
            refusal(&text_with(&[value(&applied)], 0))
                .contains("is an unpattern that applied, but such an edit is always a proposal")
        );
    }

    #[test]
    fn an_id_that_is_not_the_hash_of_its_event_stops_every_run() {
        let mut event = event_value(&deny_private()).expect("data");
        event["id"] = json!("0123456789abcdef");
        assert!(refusal(&text_with(&[event.clone()], 0)).contains("not the hash"));
        // An edit of the event after it was written.
        let mut edited = event_value(&deny_private()).expect("data");
        edited["path"] = json!("Elsewhere");
        assert!(refusal(&text_with(&[edited], 0)).contains("not the hash"));
    }

    #[test]
    fn published_above_the_number_of_events_stops_every_run() {
        let event = event_value(&deny_private()).expect("data");
        assert!(
            refusal(&text_with(std::slice::from_ref(&event), 2))
                .contains("above the number of events")
        );
        assert!(refusal(&text_with(&[], 1)).contains("above the number of events"));
        assert!(refusal(&text_with(&[event], -1)).contains("whole number"));
        assert_eq!(
            parse_edits(Some("{\"edits\": [], \"published\": 0.0}")),
            Ok(EditLog::default())
        );
    }

    #[test]
    fn a_decision_of_an_unknown_or_already_decided_proposal_stops_every_run() {
        let first = proposal();
        let confirmed = decision(&first, "confirmed", "2031-06-01T15:00:00Z");
        let rejected = decision(&first, "rejected", "2031-06-01T16:00:00Z");
        let value = |event: &Event| event_value(event).expect("data");
        // Unknown: the proposal is not in the log.
        assert!(refusal(&text_with(&[value(&confirmed)], 0)).contains("not an earlier proposal"));
        // Not earlier: the decision comes first.
        assert!(
            refusal(&text_with(&[value(&confirmed), value(&first)], 0))
                .contains("not an earlier proposal")
        );
        // Already decided.
        assert!(
            refusal(&text_with(
                &[value(&first), value(&confirmed), value(&rejected)],
                0
            ))
            .contains("not an earlier proposal")
        );
        // An event that is not a proposal cannot be decided.
        let applied = deny_private();
        let wrong = decision(&applied, "rejected", "2031-06-01T16:00:00Z");
        assert!(
            refusal(&text_with(&[value(&applied), value(&wrong)], 0))
                .contains("not an earlier proposal")
        );
        // A decision of another edit than its proposal.
        let mut other = decision(&first, "rejected", "2031-06-01T16:00:00Z");
        other.path = "Elsewhere".to_owned();
        other.id = event_id(&other).expect("the event has an id");
        assert!(
            refusal(&text_with(&[value(&first), value(&other)], 0))
                .contains("another action or path")
        );
        // A decision of another face than the view.
        for face in ["command-line", "mcp-server"] {
            let mut agent = decision(&first, "confirmed", "2031-06-01T15:00:00Z");
            agent.face = face.to_owned();
            agent.id = event_id(&agent).expect("the event has an id");
            assert!(
                refusal(&text_with(&[value(&first), value(&agent)], 0))
                    .contains("only the author decides")
            );
        }
        // A proposal that comes again after its rejection, with the same id,
        // is open again, and can be decided again.
        let log = log_of(vec![first.clone(), rejected.clone(), first.clone()], 0);
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(parse_edits(Some(&text)), Ok(log.clone()));
        assert_eq!(log.open_proposals(), std::slice::from_ref(&first));
        let again = text_with(
            &[
                value(&first),
                value(&rejected),
                value(&first),
                value(&rejected),
            ],
            0,
        );
        assert_eq!(
            parse_edits(Some(&again)).map(|log| log.open_proposals()),
            Ok(Vec::new())
        );
        // One decision is right.
        let text = text_with(&[value(&first), value(&confirmed)], 2);
        assert_eq!(
            parse_edits(Some(&text)).map(|log| log.open_proposals()),
            Ok(Vec::new())
        );
    }

    #[test]
    fn a_file_in_another_form_stops_every_run() {
        let event = event_value(&deny_private()).expect("data");
        // The event with one key changed, and the id of the changed event:
        // only the change can stop the read.
        let with = |key: &str, item: Value| {
            let mut changed = event.clone();
            changed[key] = item;
            let mut without = changed.clone();
            without.as_object_mut().expect("an object").remove("id");
            let canonical = to_canonical_json(&without).expect("data");
            changed["id"] = json!(sha256_hex(&canonical)[..16]);
            text_with(&[changed], 0)
        };
        for text in [
            "not JSON".to_owned(),
            "[]".to_owned(),
            "{\"edits\": []}".to_owned(),
            "{\"edits\": [], \"published\": 0, \"more\": 1}".to_owned(),
            "{\"edits\": {}, \"published\": 0}".to_owned(),
            text_with(&[json!("deny")], 0),
            with("action", json!("open")),
            with("state", json!("done")),
            with("face", json!("agent")),
            with("device", json!("two\nlines")),
            with("time", json!("2031-06-31T09:00:00Z")),
            with("path", json!("../Private")),
            with("more", json!(true)),
            with("proposal", json!("34f508006aa66095")),
            with("removes", json!([])),
            with("removes", json!(["b.md", "a.md"])),
            with("affects", json!(["Notes/Plan.md"])),
            with("action", json!("allow")),
            with("action", json!("ignore")),
        ] {
            refusal(&text);
        }
    }

    #[test]
    fn the_edits_of_the_noindex_folders_are_read_as_decision_r114_says() {
        let at = |action, face, state| {
            Event::new(EventFacts {
                face,
                ..facts(action, "Archive", state, "2031-06-01T12:00:00Z")
            })
            .expect("the event has an id")
        };
        // A noindex applies from every face; an index from the command line
        // program and the author.
        let applied = vec![
            at("noindex", "mcp-server", "applied"),
            at("index", "command-line", "applied"),
            at("noindex", "plugin", "applied"),
            at("index", "plugin", "applied"),
        ];
        let log = log_of(applied, 0);
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(parse_edits(Some(&text)), Ok(log));
        // An index of an agent is a proposal that the author confirms.
        let proposed = at("index", "mcp-server", "proposed");
        let confirmed = decision(&proposed, "confirmed", "2031-06-01T13:00:00Z");
        let log = log_of(vec![proposed, confirmed], 0);
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(
            parse_edits(Some(&text)).map(|log| log.open_proposals()),
            Ok(Vec::new())
        );
        let value = |event: &Event| event_value(event).expect("data");
        assert!(
            refusal(&text_with(&[value(&at("index", "mcp-server", "applied"))], 0)).contains(
                "is an index that applied from the face mcp-server, but an index of an agent is always a proposal"
            )
        );
        let with_removes = Event::new(EventFacts {
            removes: vec!["Archive/a.md".to_owned()],
            face: "mcp-server",
            ..facts("index", "Archive", "proposed", "2031-06-01T12:00:00Z")
        })
        .expect("the event has an id");
        assert!(
            refusal(&text_with(&[value(&with_removes)], 0))
                .contains("has a list \"removes\", which an edit of the noindex folders never has")
        );
        let with_affects = Event::new(EventFacts {
            affects: vec!["a.md".to_owned()],
            ..facts("noindex", "Archive", "proposed", "2031-06-01T12:00:00Z")
        })
        .expect("the event has an id");
        assert!(refusal(&text_with(&[value(&with_affects)], 0)).contains("\"affects\""));
        assert!(is_always_proposed("index", "mcp-server"));
        assert!(!is_always_proposed("index", "command-line"));
        assert!(!is_always_proposed("index", "plugin"));
        assert!(!is_always_proposed("noindex", "mcp-server"));
        assert!(is_always_proposed("allow", "plugin"));
        assert!(is_always_proposed("unignore", "command-line"));
        assert!(!is_always_proposed("deny", "mcp-server"));
        assert!(is_noindex_edit("index") && is_noindex_edit("noindex") && !is_noindex_edit("deny"));
    }

    #[test]
    fn the_edits_of_the_all_rights_reserved_note_types_are_read_as_decision_r182_says() {
        let at = |action, path| {
            Event::new(EventFacts {
                face: "plugin",
                ..facts(action, path, "applied", "2031-06-01T12:00:00Z")
            })
            .expect("the event has an id")
        };
        let log = log_of(
            vec![at("reserved", "manuals"), at("unreserved", "x_1-b")],
            0,
        );
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(parse_edits(Some(&text)), Ok(log));
        let value = |event: &Event| event_value(event).expect("data");
        assert!(
            refusal(&text_with(&[value(&at("reserved", "Product manuals"))], 0))
                .contains("has a path that is not the name of a note type")
        );
        let with_removes = Event::new(EventFacts {
            removes: vec!["Notes/One.md".to_owned()],
            face: "plugin",
            ..facts("unreserved", "manuals", "applied", "2031-06-01T12:00:00Z")
        })
        .expect("the event has an id");
        assert!(refusal(&text_with(&[value(&with_removes)], 0)).contains(
            "has a list \"removes\", which an edit of the all-rights-reserved note types never has"
        ));
        for face in ["mcp-server", "command-line", "plugin"] {
            assert!(!is_always_proposed("reserved", face));
            assert!(!is_always_proposed("unreserved", face));
        }
        assert!(is_reserved_edit("reserved") && is_reserved_edit("unreserved"));
        assert!(!is_reserved_edit("thirdparty") && !is_third_party_edit("reserved"));
    }

    #[test]
    fn the_edits_of_the_private_properties_are_read_as_decision_r218_says() {
        let at = |action, path, removes| {
            Event::new(EventFacts {
                face: "plugin",
                removes,
                ..facts(action, path, "applied", "2031-06-01T12:00:00Z")
            })
            .expect("the event has an id")
        };
        let log = log_of(
            vec![
                at("hide", "Lent to: \"x\"", Vec::new()),
                at("show", "tags", Vec::new()),
                at("hide", "a/b", Vec::new()),
            ],
            0,
        );
        let text = log.text().expect("the log has a canonical form");
        assert_eq!(parse_edits(Some(&text)), Ok(log));
        let value = |event: &Event| event_value(event).expect("data");
        assert!(
            refusal(&text_with(&[value(&at("hide", "lent_to:", Vec::new()))], 0))
                .contains("has a path that is not the name of a property")
        );
        let with_removes = at("show", "lent_to", vec!["Notes/One.md".to_owned()]);
        assert!(
            refusal(&text_with(&[value(&with_removes)], 0)).contains(
                "has a list \"removes\", which an edit of the private properties never has"
            )
        );
        for face in ["mcp-server", "command-line", "plugin"] {
            assert!(!is_always_proposed("hide", face));
            assert!(!is_always_proposed("show", face));
        }
        assert!(is_property_edit("hide") && is_property_edit("show"));
        assert!(!is_property_edit("ignore") && !is_reserved_edit("hide"));
    }
}
