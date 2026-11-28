//! Reads newline-ended lines from a byte stream, refusing any line longer than the current limit.

use tokio::io::{AsyncRead, AsyncReadExt as _};

/// Bytes read from the stream per call.
const CHUNK: usize = 8 * 1024;

/// A line reader over one half of a link.
#[derive(Debug)]
pub struct Lines<R> {
    reader: R,
    buffer: Vec<u8>,
    limit: usize,
}

impl<R: AsyncRead + Unpin> Lines<R> {
    /// Starts reading `reader`, ending the stream at any line longer than `limit` bytes.
    pub fn new(reader: R, limit: usize) -> Self {
        Self { reader, buffer: Vec::new(), limit }
    }

    /// Changes the longest line allowed from here on (raised once the peer has proved itself).
    pub fn set_limit(&mut self, limit: usize) {
        self.limit = limit;
    }

    /// The next line without its newline, with bytes that are not UTF-8 replaced; `None` at the end of
    /// the stream, on a read error, or on an over-long line.
    pub async fn next(&mut self) -> Option<String> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                if end > self.limit {
                    return None;
                }
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                return Some(String::from_utf8_lossy(&line).trim_end().to_owned());
            }
            if self.buffer.len() > self.limit {
                return None;
            }
            let mut chunk = [0u8; CHUNK];
            match self.reader.read(&mut chunk).await {
                Ok(0) | Err(_) => return None,
                Ok(read) => self.buffer.extend_from_slice(&chunk[..read]),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn splits_lines_and_ends_with_the_stream() {
        let mut lines = Lines::new(&b"one\r\ntwo\nthree"[..], 64);
        assert_eq!(lines.next().await.as_deref(), Some("one"));
        assert_eq!(lines.next().await.as_deref(), Some("two"));
        assert_eq!(lines.next().await, None);
    }

    #[tokio::test]
    async fn an_over_long_line_ends_the_stream() {
        let long = vec![b'x'; 64 + CHUNK + 1];
        let mut lines = Lines::new(&long[..], 64);
        assert_eq!(lines.next().await, None);
    }

    #[tokio::test]
    async fn bytes_that_are_not_utf8_do_not_end_the_stream() {
        let mut lines = Lines::new(&b"caf\xc3\nnext\n"[..], 64);
        assert_eq!(lines.next().await.as_deref(), Some("caf\u{FFFD}"));
        assert_eq!(lines.next().await.as_deref(), Some("next"));
    }
}
