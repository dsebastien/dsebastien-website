//! The name patterns (issue 262, R175): the guard of a list of globs on the
//! name of a note or of a canvas. The rules are in `documentation/Business
//! Rules.md` (rules 2 and 4) and `documentation/Canonical Form.md`, section
//! "The name patterns". The TypeScript twin is
//! `apps/plugin/src/publishing/glob.ts`. Change both in the same commit.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use unicode_normalization::{UnicodeNormalization, is_nfc};

/// True when the text can be a name pattern: it is not empty and it has no
/// `/`. A name has no `/`, so such a pattern would match nothing and give a
/// false sense of a guard.
pub fn is_name_pattern(text: &str) -> bool {
    !text.is_empty() && !text.contains('/')
}

/// The text in the composed Unicode form (NFC), copied only when it is not in
/// that form already.
fn composed(text: &str) -> Cow<'_, str> {
    if is_nfc(text) {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(text.nfc().collect())
    }
}

/// The name that the patterns read: the file name of a note or of a canvas
/// without its folder and without `.md` (`.canvas`). `None` for a file that
/// is neither: the patterns guard notes and canvases only.
pub fn name_of_path(path: &str) -> Option<&str> {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".canvas"))
}

/// True when the glob matches the whole name: `*` stands for any characters
/// (none too), `?` for one character, and every other character for itself,
/// in its exact letter case. A character is a code point, and the pattern and
/// the name are both in the composed Unicode form first.
#[cfg(test)]
pub fn matches_name(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = composed(pattern).chars().collect();
    let name: Vec<char> = composed(name).chars().collect();
    matches_code_points(&pattern, &name)
}

/// The match of two lists of code points: one pass with a return to the last
/// `*`, so no pattern is slow.
fn matches_code_points(pattern: &[char], name: &[char]) -> bool {
    let mut at = 0;
    let mut on = 0;
    let mut star: Option<usize> = None;
    let mut mark = 0;
    while on < name.len() {
        match pattern.get(at) {
            Some('*') => {
                star = Some(at);
                at += 1;
                mark = on;
            }
            Some(letter) if *letter == '?' || *letter == name[on] => {
                at += 1;
                on += 1;
            }
            _ => match star {
                Some(last) => {
                    at = last + 1;
                    mark += 1;
                    on = mark;
                }
                None => return false,
            },
        }
    }
    while pattern.get(at) == Some(&'*') {
        at += 1;
    }
    at == pattern.len()
}

/// The first pattern of the list that matches the name of this vault path, or
/// `None`: no pattern, a file that is no note and no canvas, or no match. A
/// match is a guard (rule 4): the file is never published.
pub fn pattern_of_path<'a>(path: &str, patterns: &'a [String]) -> Option<&'a str> {
    if patterns.is_empty() {
        return None;
    }
    let name = name_of_path(path)?;
    let letters: Vec<char> = composed(name).chars().collect();
    patterns
        .iter()
        .find(|pattern| matches_code_points(&compiled(pattern), &letters))
        .map(String::as_str)
}

thread_local! {
    /// The code points of each pattern in the composed form, by the text of
    /// the pattern: built once, as `COMPOSED` of the TypeScript twin keeps
    /// them for the list that it was given.
    static COMPILED: RefCell<HashMap<String, Rc<[char]>>> = RefCell::new(HashMap::new());
}

/// The code points of a pattern in the composed Unicode form, from the memo.
fn compiled(pattern: &str) -> Rc<[char]> {
    COMPILED.with(|memo| {
        let mut memo = memo.borrow_mut();
        if let Some(found) = memo.get(pattern) {
            return Rc::clone(found);
        }
        let letters: Rc<[char]> = composed(pattern).chars().collect();
        memo.insert(pattern.to_owned(), Rc::clone(&letters));
        letters
    })
}

#[cfg(test)]
mod tests {
    use super::{is_name_pattern, matches_name, name_of_path, pattern_of_path};
    use serde_json::Value;

    /// The cases that the TypeScript implementation reads too
    /// (`apps/plugin/src/publishing/glob.spec.ts`).
    const CASES: &str = include_str!("../../fixtures/canonical/names.json");

    #[test]
    fn guards_the_paths_as_the_shared_cases_state() {
        let all: Value = serde_json::from_str(CASES).expect("the cases file is JSON");
        let cases = all["glob"].as_array().expect("the file has the glob cases");
        assert!(cases.len() > 20);
        for case in cases {
            let pattern = vec![case["pattern"].as_str().expect("a pattern").to_owned()];
            let path = case["path"].as_str().expect("a path");
            assert_eq!(
                Some(pattern_of_path(path, &pattern).is_some()),
                case["matches"].as_bool(),
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn reads_the_name_of_a_path() {
        assert_eq!(name_of_path("A/B/Note.md"), Some("Note"));
        assert_eq!(name_of_path("Note.md"), Some("Note"));
        assert_eq!(name_of_path("A/Board.canvas"), Some("Board"));
        assert_eq!(name_of_path("A/Picture.png"), None);
        assert_eq!(name_of_path("A/Note.MD"), None);
    }

    #[test]
    fn checks_the_form_of_a_pattern() {
        assert!(is_name_pattern("Draft *"));
        assert!(!is_name_pattern(""));
        assert!(!is_name_pattern("a/b"));
        assert!(!is_name_pattern("/"));
    }

    #[test]
    fn gives_the_first_pattern_that_matches() {
        let patterns = vec!["Zed*".to_owned(), "Draft *".to_owned(), "*".to_owned()];
        assert_eq!(
            pattern_of_path("A/Draft one.md", &patterns),
            Some("Draft *")
        );
        assert_eq!(pattern_of_path("A/Draft one.md", &[]), None);
    }

    #[test]
    fn ends_at_once_on_a_long_run_of_stars() {
        let name = "a".repeat(5000);
        assert!(!matches_name("*a*a*a*a*a*a*a*a*a*a*b", &name));
        assert!(matches_name("*a*a*a*a*a*a*a*a*a*a", &name));
    }
}
