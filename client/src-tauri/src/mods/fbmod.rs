// Parses Frosty .fbmod headers and .fbcollection manifests from bytes. Never panics.
use serde::Deserialize;

// "FROSTY\0\1" read little-endian, as in Kyber.
const FBMOD_MAGIC: u64 = 0x0100_5954_534F_5246;
const COLLECTION_MAGIC: u32 = 0x4643_4F4C;
const PROFILE: &str = "starwarsbattlefrontii";

// Text fields from a .fbmod header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FbHeader {
    pub name: String,
    pub author: String,
    pub category: String,
    pub version: String,
    pub description: String,
    pub link: Option<String>,
}

// Manifest JSON stored inside a .fbcollection.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct CollectionManifest {
    pub link: String,
    pub title: String,
    pub author: String,
    pub version: String,
    pub description: String,
    pub category: String,
    pub mods: Vec<String>,
}

// Bounds-checked little-endian cursor.
struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    // Takes n bytes or None at end of input.
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(n)?;
        let slice = self.bytes.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    // Reads a little-endian u32.
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    // Reads a little-endian u64.
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }

    // Reads a string prefixed by a one-byte length.
    fn sized_string(&mut self) -> Option<String> {
        let len = *self.take(1)?.first()? as usize;
        Some(lossy(self.take(len)?))
    }

    // Reads a NUL-terminated string.
    fn terminated_string(&mut self) -> Option<String> {
        let rest = self.bytes.get(self.pos..)?;
        let end = rest.iter().position(|byte| *byte == 0)?;
        self.pos += end + 1;
        Some(lossy(&rest[..end]))
    }
}

// Decodes text as Latin-1 like the server and Kyber.
fn lossy(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| char::from(*byte)).collect()
}

// Reads a .fbmod header; None when corrupt or not Battlefront II.
pub fn parse_fbmod(bytes: &[u8]) -> Option<FbHeader> {
    let mut cursor = Cursor { bytes, pos: 0 };
    if cursor.u64()? != FBMOD_MAGIC {
        return None;
    }
    let version = cursor.u32()?;
    if version < 1 {
        return None;
    }
    cursor.u64()?; // dataOffset
    cursor.u32()?; // dataCount
    if !cursor.sized_string()?.eq_ignore_ascii_case(PROFILE) {
        return None;
    }
    cursor.u32()?; // gameVersion
    let name = cursor.terminated_string()?;
    let author = cursor.terminated_string()?;
    let category = cursor.terminated_string()?;
    let mod_version = cursor.terminated_string()?;
    let description = cursor.terminated_string()?;
    let link = if version >= 5 {
        Some(cursor.terminated_string()?).filter(|text| !text.is_empty())
    } else {
        None
    };
    Some(FbHeader { name, author, category, version: mod_version, description, link })
}

// Reads the manifest offset and size from a .fbcollection header.
pub fn parse_collection_header(bytes: &[u8]) -> Option<(u64, u64)> {
    let mut cursor = Cursor { bytes, pos: 0 };
    if cursor.u32()? != COLLECTION_MAGIC {
        return None;
    }
    cursor.u32()?; // version
    let offset = cursor.u32()?;
    let size = cursor.u32()?;
    Some((u64::from(offset), u64::from(size)))
}

// Parses the manifest JSON of a .fbcollection.
pub fn parse_manifest(bytes: &[u8]) -> Option<CollectionManifest> {
    serde_json::from_slice(bytes).ok()
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;

    // Builds a .fbmod header byte fixture.
    pub fn fbmod_bytes(profile: &str, version: u32, category: &str, name: &str, mod_version: &str, link: &str) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&[0x46, 0x52, 0x4F, 0x53, 0x54, 0x59, 0x00, 0x01]);
        out.extend_from_slice(&version.to_le_bytes());
        out.extend_from_slice(&0u64.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.push(profile.len() as u8);
        out.extend_from_slice(profile.as_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
        for text in [name, "someone", category, mod_version, "desc"] {
            out.extend_from_slice(text.as_bytes());
            out.push(0);
        }
        if version >= 5 {
            out.extend_from_slice(link.as_bytes());
            out.push(0);
        }
        out
    }

    // Builds a .fbcollection file with the given manifest JSON.
    pub fn collection_bytes(manifest_json: &str) -> Vec<u8> {
        let offset = 28u32;
        let mut out = Vec::new();
        out.extend_from_slice(&COLLECTION_MAGIC.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        out.extend_from_slice(&(manifest_json.len() as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(manifest_json.as_bytes());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;

    // A v5 header yields every text field and the Nexus link.
    #[test]
    fn parses_v5_header() {
        let bytes = fbmod_bytes("StarWarsBattlefrontII", 5, "Gameplay", "Cool Mod", "1.2", "https://nexus/x");
        let header = parse_fbmod(&bytes).unwrap();
        assert_eq!(header.name, "Cool Mod");
        assert_eq!(header.category, "Gameplay");
        assert_eq!(header.version, "1.2");
        assert_eq!(header.link.as_deref(), Some("https://nexus/x"));
    }

    // Pre-v5 headers carry no link.
    #[test]
    fn v4_header_has_no_link() {
        let bytes = fbmod_bytes("starwarsbattlefrontii", 4, "Skin", "Old", "1", "");
        assert_eq!(parse_fbmod(&bytes).unwrap().link, None);
    }

    // Other games, bad magic, and truncated files are skipped.
    #[test]
    fn rejects_bad_input() {
        assert!(parse_fbmod(&fbmod_bytes("fifa", 5, "Skin", "x", "1", "")).is_none());
        assert!(parse_fbmod(b"not a mod").is_none());
        let good = fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "x", "1", "l");
        for cut in 0..good.len() {
            assert!(parse_fbmod(&good[..cut]).is_none());
        }
    }

    // Header text is decoded as Latin-1, not UTF-8.
    #[test]
    fn decodes_latin1() {
        let mut bytes = fbmod_bytes("starwarsbattlefrontii", 4, "Skin", "Caf@", "1", "");
        let at = bytes.iter().position(|b| *b == b'@').unwrap();
        bytes[at] = 0xE9;
        assert_eq!(parse_fbmod(&bytes).unwrap().name, "Caf\u{e9}");
    }

    // The magic is the literal bytes FROSTY 00 01.
    #[test]
    fn magic_is_frosty() {
        assert_eq!(FBMOD_MAGIC.to_le_bytes(), [0x46, 0x52, 0x4F, 0x53, 0x54, 0x59, 0x00, 0x01]);
    }

    // Collections expose their manifest and nested mod list.
    #[test]
    fn parses_collection() {
        let json = r#"{"link":"","title":"Pack","author":"a","version":"1","description":"","category":"Gameplay","mods":["a.fbmod"],"modVersions":["1"]}"#;
        let bytes = collection_bytes(json);
        let (offset, size) = parse_collection_header(&bytes).unwrap();
        let manifest = parse_manifest(&bytes[offset as usize..(offset + size) as usize]).unwrap();
        assert_eq!(manifest.title, "Pack");
        assert_eq!(manifest.mods, vec!["a.fbmod".to_string()]);
    }
}
