//! Validation issues: a dotted path into a content file plus a readable message.

use std::fmt;

/// One problem found while validating a content file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    path: String,
    message: String,
}

impl Issue {
    /// Creates an issue at a dotted `path` such as `planets.3.owner`; an empty path means the root.
    pub fn new(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self { path: path.into(), message: message.into() }
    }

    /// Creates an issue about the whole file, such as a JSON syntax or shape error.
    pub fn file(message: impl Into<String>) -> Self {
        Self::new("(file)", message)
    }

    /// Dotted path into the file, or `(root)` for the document itself.
    #[must_use]
    pub fn path(&self) -> &str {
        if self.path.is_empty() { "(root)" } else { &self.path }
    }

    /// Readable description of the problem.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for Issue {
    /// Renders `path: message`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path(), self.message)
    }
}

/// Joins issues into one `; `-separated line for logs and errors.
pub(crate) fn join(issues: &[Issue]) -> String {
    issues.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
}
