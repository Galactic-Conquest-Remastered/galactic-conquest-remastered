//! Cleans chat text: strips control and direction characters, collapses whitespace, and bounds the length.

use gc_protocol::{ChatRefusal, MAX_CHAT_CHARS};

/// Cleans text a seat typed in the campaign; refuses empty or over-long lines.
///
/// # Errors
/// Returns [`ChatRefusal::Empty`] when nothing is left and [`ChatRefusal::TooLong`] past [`MAX_CHAT_CHARS`].
pub fn clean(raw: &str) -> Result<String, ChatRefusal> {
    let text = normalize(raw);
    if text.is_empty() {
        return Err(ChatRefusal::Empty);
    }
    if text.chars().count() > MAX_CHAT_CHARS {
        return Err(ChatRefusal::TooLong);
    }
    Ok(text)
}

/// Cleans text said in a battle, cutting it to [`MAX_CHAT_CHARS`]; `None` when nothing is left.
#[must_use]
pub fn clip(raw: &str) -> Option<String> {
    let text: String = normalize(raw).chars().take(MAX_CHAT_CHARS).collect();
    let text = text.trim_end().to_owned();
    (!text.is_empty()).then_some(text)
}

/// A display name with hidden and direction characters removed; `?` when nothing visible is left.
#[must_use]
pub fn name(raw: &str) -> String {
    let visible = normalize(raw);
    if visible.is_empty() { "?".to_owned() } else { visible }
}

/// Drops hidden characters and turns every whitespace run into one space, trimmed.
fn normalize(raw: &str) -> String {
    let visible: String = raw.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !hidden(*c)).collect();
    visible.split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Control characters, and the format characters that can hide text or flip its direction.
fn hidden(c: char) -> bool {
    c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_characters_and_extra_spaces_are_removed() {
        assert_eq!(clean("  hi\u{202E}\u{0}  there\n\tyou ").unwrap(), "hi there you");
    }

    #[test]
    fn empty_and_over_long_lines_are_refused() {
        assert_eq!(clean(" \u{200B} "), Err(ChatRefusal::Empty));
        assert_eq!(clean(&"x".repeat(MAX_CHAT_CHARS + 1)), Err(ChatRefusal::TooLong));
        assert!(clean(&"é".repeat(MAX_CHAT_CHARS)).is_ok());
    }

    #[test]
    fn names_lose_direction_overrides() {
        assert_eq!(name("Han\u{202E}olo"), "Hanolo");
        assert_eq!(name("\u{200B}"), "?");
    }

    #[test]
    fn battle_text_is_cut_instead_of_refused() {
        assert_eq!(clip(&"x".repeat(MAX_CHAT_CHARS + 5)).unwrap().len(), MAX_CHAT_CHARS);
        assert_eq!(clip("\u{7}"), None);
    }
}
