//! Renders JSON values as a Lua literal the plugin can `require`.

use std::fmt::Write;

use serde_json::Value;

/// The value as a Lua expression: tables for objects and arrays, escaped strings, `nil` for null.
#[must_use]
pub fn literal(value: &Value) -> String {
    match value {
        Value::Null => "nil".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::String(text) => quoted(text),
        Value::Array(items) => format!("{{ {} }}", items.iter().map(literal).collect::<Vec<_>>().join(", ")),
        Value::Object(fields) => {
            let parts: Vec<String> = fields.iter().map(|(key, item)| format!("[{}] = {}", quoted(key), literal(item))).collect();
            format!("{{ {} }}", parts.join(", "))
        }
    }
}

/// A double-quoted Lua string; every byte that could end or escape the string is escaped.
fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' => out.push_str("\\r"),
            '\n' => out.push_str("\\n"),
            c if u32::from(c) < 0x20 || c == '\u{7f}' => {
                let _ = write!(out, "\\{:03}", u32::from(c));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn renders_nested_tables() {
        assert_eq!(literal(&json!({ "a": [1, true, null] })), r#"{ ["a"] = { 1, true, nil } }"#);
    }

    #[test]
    fn escapes_anything_that_could_break_out_of_a_string() {
        assert_eq!(quoted("a\"b\\c\nd\u{0}e]]"), r#""a\"b\\c\nd\000e]]""#);
    }
}
