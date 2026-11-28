// Nexus Mods GraphQL browse/search, HTML stripping, and the mod-page file-id scrape.
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use super::nexus_auth::{self, BROWSER_USER_AGENT, GAME_DOMAIN, GAME_ID};
use super::nexus_hosts;

const GRAPHQL_URL: &str = "https://api.nexusmods.com/v2/graphql";
const MAX_PER_PAGE: u32 = 50;

// Nexus browse categories as Kyber lists them (id 0 = all mods).
const CATEGORIES: [(u32, &str); 13] = [
    (0, "All Mods"),
    (3, "Audio"),
    (7, "Gameplay"),
    (4, "Maps"),
    (2, "Miscellaneous"),
    (6, "Models and Textures"),
    (15, "Skins and Abilities - Classes"),
    (14, "Skins and Abilities - Heroes"),
    (8, "User Interface"),
    (10, "Utilities"),
    (1, "Vehicles"),
    (5, "Visuals and Graphics"),
    (11, "Weapons"),
];

// Sort choices; matches types.ts NexusSort.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NexusSort {
    Endorsements,
    Trending,
    Downloads,
    Published,
    LastUpdated,
}

// Browse request from the UI; matches types.ts NexusSearchQuery.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusSearchQuery {
    pub text: Option<String>,
    pub category_id: Option<u32>,
    pub sort: NexusSort,
    pub offset: u32,
    pub per_page: u32,
}

// Browse category; matches types.ts NexusCategory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusCategory {
    pub id: u32,
    pub name: String,
    pub likely_server_side: bool,
}

// Mod card; matches types.ts NexusModSummary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusModSummary {
    pub mod_id: u64,
    pub name: String,
    pub author: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture_url: Option<String>,
    pub endorsements: u64,
    pub downloads: u64,
    pub category: String,
    pub likely_server_side: bool,
    pub version: String,
    pub updated_at: String,
}

// One downloadable file; matches types.ts NexusFile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusFile {
    pub file_id: u64,
    pub name: String,
    pub version: String,
    pub kind: &'static str,
    pub size_bytes: u64,
    pub description: String,
}

// Mod page; matches types.ts NexusModDetail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusModDetail {
    #[serde(flatten)]
    pub summary: NexusModSummary,
    pub description: String,
    pub files: Vec<NexusFile>,
}

// One page of results; matches types.ts NexusSearchPage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusSearchPage {
    pub total: u64,
    pub mods: Vec<NexusModSummary>,
}

// Mod and file ids found for a link; matches the nexus_resolve_link return type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLink {
    pub mod_id: u64,
    pub file_id: u64,
}

// Kyber treats Gameplay and Maps as server-side.
pub fn likely_server_side(category: &str) -> bool {
    matches!(category.trim().to_lowercase().as_str(), "gameplay" | "maps" | "map")
}

// Category list for the browser UI.
pub fn categories() -> Vec<NexusCategory> {
    CATEGORIES
        .iter()
        .map(|(id, name)| NexusCategory { id: *id, name: (*name).to_string(), likely_server_side: likely_server_side(name) })
        .collect()
}

// Looks up a category name by id (None for "all" or unknown).
fn category_name(id: u32) -> Option<&'static str> {
    CATEGORIES.iter().find(|(known, _)| *known == id && id != 0).map(|(_, name)| *name)
}

// GraphQL ModsSort object for a UI sort (same fields as Kyber's SortBy.gqlSort).
pub fn sort_input(sort: NexusSort) -> Value {
    let field = match sort {
        NexusSort::Endorsements => "endorsements",
        NexusSort::Trending => "relevance",
        NexusSort::Downloads => "downloads",
        NexusSort::Published => "createdAt",
        NexusSort::LastUpdated => "updatedAt",
    };
    json!({ field: { "direction": "DESC" } })
}

const BROWSE_QUERY: &str = "query Browse($filter: ModsFilter, $facets: ModsFacet, $sort: ModsSort!, $count: Int, $offset: Int) { \
mods(filter: $filter, facets: $facets, sort: [$sort], count: $count, offset: $offset) { totalCount nodes { \
modId name author summary pictureUrl thumbnailUrl endorsements downloads version updatedAt modCategory { name } uploader { name } } } }";

const DETAIL_QUERY: &str = "query Detail($ids: [CompositeIdInput!]!, $modId: ID!) { \
legacyMods(ids: $ids, count: 1) { nodes { modId name author summary description pictureUrl thumbnailUrl endorsements downloads version updatedAt modCategory { name } uploader { name } } } \
modFiles(gameId: 2229, modId: $modId) { fileId name version categoryId sizeInBytes description } }";

// Builds the Browse variables: game filter, optional name wildcard, optional category facet.
pub fn browse_variables(query: &NexusSearchQuery) -> Value {
    let mut filter = json!({
        "gameId": [{ "value": GAME_ID.to_string() }],
        "adultContent": [{ "value": false }],
    });
    if let Some(text) = query.text.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        filter["name"] = json!([{ "value": text, "op": "WILDCARD" }]);
    }
    let facets = match query.category_id.and_then(category_name) {
        Some(name) => json!({ "categoryName": [name] }),
        None => Value::Null,
    };
    json!({
        "filter": filter,
        "facets": facets,
        "sort": sort_input(query.sort),
        "count": query.per_page.clamp(1, MAX_PER_PAGE),
        "offset": query.offset,
    })
}

// Reads a JSON number that may arrive as a string.
fn number(value: Option<&Value>) -> u64 {
    match value {
        Some(Value::Number(number)) => number.as_u64().unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

// Reads a string field, empty when absent.
fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

// Maps one GraphQL mod node to a summary.
pub fn map_summary(node: &Value) -> NexusModSummary {
    let category = node.pointer("/modCategory/name").and_then(Value::as_str).unwrap_or("").to_string();
    let author = Some(text(node, "author"))
        .filter(|name| !name.is_empty())
        .or_else(|| node.pointer("/uploader/name").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let picture = ["thumbnailUrl", "pictureUrl"]
        .iter()
        .filter_map(|key| node.get(*key).and_then(Value::as_str))
        .find(|url| !url.is_empty())
        .map(str::to_string);
    NexusModSummary {
        mod_id: number(node.get("modId")),
        name: text(node, "name"),
        author,
        summary: strip_html(&text(node, "summary")),
        picture_url: picture,
        endorsements: number(node.get("endorsements")),
        downloads: number(node.get("downloads")),
        likely_server_side: likely_server_side(&category),
        category,
        version: text(node, "version"),
        updated_at: text(node, "updatedAt"),
    }
}

// Nexus file category id -> UI kind (1 main, 2 update, 3 optional, 5 misc, 4/7 old/archived).
fn file_kind(category_id: u64) -> &'static str {
    match category_id {
        1 | 2 => "main",
        3 => "optional",
        5 => "misc",
        _ => "archived",
    }
}

// Maps one modFiles entry; None for deleted files.
pub fn map_file(node: &Value) -> Option<NexusFile> {
    let category_id = number(node.get("categoryId"));
    if category_id == 6 {
        return None;
    }
    Some(NexusFile {
        file_id: number(node.get("fileId")),
        name: text(node, "name"),
        version: text(node, "version"),
        kind: file_kind(category_id),
        size_bytes: number(node.get("sizeInBytes")),
        description: strip_html(&text(node, "description")),
    })
}

// Builds a result page from a Browse response `data` object.
pub fn map_search_page(data: &Value) -> NexusSearchPage {
    let mods = data.pointer("/mods/nodes").and_then(Value::as_array).map(|nodes| nodes.iter().map(map_summary).collect()).unwrap_or_default();
    NexusSearchPage { total: number(data.pointer("/mods/totalCount")), mods }
}

// Builds a mod page from a Detail response `data` object.
pub fn map_detail(data: &Value) -> Option<NexusModDetail> {
    let node = data.pointer("/legacyMods/nodes/0")?;
    let files = data.get("modFiles").and_then(Value::as_array).map(|list| list.iter().filter_map(map_file).collect()).unwrap_or_default();
    Some(NexusModDetail { summary: map_summary(node), description: strip_html(&text(node, "description")), files })
}

// Posts a GraphQL request; the key is optional because browsing works signed out.
async fn graphql(key: Option<&str>, query: &str, variables: Value) -> Result<Value, String> {
    let mut request = nexus_auth::http()
        .post(GRAPHQL_URL)
        .timeout(Duration::from_secs(30))
        .json(&json!({ "query": query, "variables": variables }));
    if let Some(key) = key {
        request = request.header("apikey", key);
    }
    let response = request.send().await.map_err(|error| format!("Could not reach Nexus Mods: {}", error.without_url()))?;
    let status = response.status();
    let body: Value = response.json().await.map_err(|_| format!("Nexus Mods returned an unreadable reply (HTTP {status})."))?;
    if let Some(message) = body.pointer("/errors/0/message").and_then(Value::as_str) {
        return Err(format!("Nexus Mods: {message}"));
    }
    if !status.is_success() {
        return Err(format!("Nexus Mods returned HTTP {status}."));
    }
    body.get("data").cloned().ok_or_else(|| "Nexus Mods reply had no data.".to_string())
}

// Category list for the browser UI (extra to the contract; optional to register).
#[tauri::command]
pub fn nexus_categories() -> Vec<NexusCategory> {
    categories()
}

// Browses or searches mods; works signed out.
#[tauri::command]
pub async fn nexus_search(app: AppHandle, query: NexusSearchQuery) -> Result<NexusSearchPage, String> {
    let key = nexus_auth::stored_key(&app)?;
    let data = graphql(key.as_deref(), BROWSE_QUERY, browse_variables(&query)).await?;
    Ok(map_search_page(&data))
}

// Loads one mod page with its files; works signed out. GraphQL is scoped to Battlefront II (gameId 2229).
#[tauri::command]
pub async fn nexus_mod(app: AppHandle, mod_id: u64) -> Result<NexusModDetail, String> {
    let key = nexus_auth::stored_key(&app)?;
    let variables = json!({ "ids": [{ "gameId": GAME_ID, "modId": mod_id }], "modId": mod_id.to_string() });
    let data = graphql(key.as_deref(), DETAIL_QUERY, variables).await?;
    map_detail(&data).ok_or_else(|| format!("Nexus mod {mod_id} was not found."))
}

// Returns the matching file when file_id is on this Battlefront II mod and, if given, the file version matches (trimmed).
pub fn file_belongs(detail: &NexusModDetail, file_id: u64, version: Option<&str>) -> Result<NexusFile, String> {
    let file = detail
        .files
        .iter()
        .find(|file| file.file_id == file_id)
        .ok_or_else(|| "That file does not belong to this Battlefront II mod.".to_string())?;
    if let Some(wanted) = version.map(str::trim).filter(|text| !text.is_empty()) {
        if file.version.trim() != wanted {
            return Err("That Nexus file is a different version.".to_string());
        }
    }
    Ok(file.clone())
}

// Fetches the Battlefront II mod, checks that file_id (and optional version) belong to it, and returns its metadata.
pub async fn verify_download(app: &AppHandle, mod_id: u64, file_id: u64, version: Option<&str>) -> Result<NexusFile, String> {
    file_belongs(&nexus_mod(app.clone(), mod_id).await?, file_id, version)
}

// Converts HTML (and Nexus markdown-ish text) to plain text with readable line breaks.
pub fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '<' {
            out.push(ch);
            continue;
        }
        let mut tag = String::new();
        for next in chars.by_ref() {
            if next == '>' {
                break;
            }
            tag.push(next);
        }
        let name = tag.trim_start_matches('/').split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("").to_lowercase();
        if matches!(name.as_str(), "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "ul" | "ol") {
            out.push('\n');
        }
    }
    let decoded = decode_entities(&out);
    let mut lines: Vec<&str> = Vec::new();
    let mut blank = 0;
    for line in decoded.lines().map(str::trim_end) {
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        lines.push(line);
    }
    lines.join("\n").trim().to_string()
}

// Decodes the common named and numeric HTML entities.
fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        match tail.find(';').filter(|end| *end <= 10) {
            Some(end) => {
                let entity = &tail[1..end];
                match entity_char(entity) {
                    Some(decoded) => {
                        out.push(decoded);
                        rest = &tail[end + 1..];
                    }
                    None => {
                        out.push('&');
                        rest = &tail[1..];
                    }
                }
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

// Resolves one entity body (without & and ;).
fn entity_char(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" | "#39" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let digits = entity.strip_prefix('#')?;
            let code = match digits.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => digits.parse().ok()?,
            };
            char::from_u32(code)
        }
    }
}

// Reads `name="value"` from a tag body (single or double quotes).
fn attribute(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let mut search_from = 0;
    while let Some(found) = tag[search_from..].find(&needle) {
        let at = search_from + found;
        let boundary = at == 0 || tag.as_bytes()[at - 1].is_ascii_whitespace();
        let after = &tag[at + needle.len()..];
        let quote = after.chars().next().filter(|c| *c == '"' || *c == '\'');
        if let (true, Some(quote)) = (boundary, quote) {
            let inner = &after[1..];
            return inner.find(quote).map(|end| decode_entities(&inner[..end]));
        }
        search_from = at + needle.len();
    }
    None
}

// Finds the file id whose `.file-expander-header` data-version equals the version, trimmed (Kyber's searchMod).
pub fn find_file_id(html: &str, version: &str) -> Option<u64> {
    let wanted = version.trim();
    if wanted.is_empty() {
        return None;
    }
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        let tail = &rest[start + 1..];
        let end = tail.find('>')?;
        let tag = &tail[..end];
        rest = &tail[end..];
        let is_header = attribute(tag, "class").is_some_and(|classes| classes.split_whitespace().any(|class| class == "file-expander-header"));
        if !is_header {
            continue;
        }
        let (Some(found), Some(id)) = (attribute(tag, "data-version"), attribute(tag, "data-id")) else { continue };
        if found.trim() == wanted {
            return id.trim().parse().ok();
        }
    }
    None
}

// Resolves a mod link + version to Nexus ids via the files tab.
#[tauri::command]
pub async fn nexus_resolve_link(link: String, version: String) -> Result<Option<ResolvedLink>, String> {
    let Some(mod_id) = nexus_hosts::parse_mod_link(&link) else { return Ok(None) };
    let page = nexus_hosts::page_client()
        .get(format!("https://www.nexusmods.com/{GAME_DOMAIN}/mods/{mod_id}?tab=files"))
        .header("user-agent", BROWSER_USER_AGENT)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|error| format!("Could not reach Nexus Mods: {}", error.without_url()))?;
    if !page.status().is_success() {
        return Err(format!("Nexus Mods returned HTTP {} for the mod page.", page.status()));
    }
    let html = page.text().await.map_err(|error| error.without_url().to_string())?;
    Ok(find_file_id(&html, &version).map(|file_id| ResolvedLink { mod_id, file_id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_html_and_entities() {
        let html = "Hello&nbsp;<b>world</b> &amp; co<br />\n<br />__Credits__<br>Line &#39;two&#39; &lt;3 &#x41;";
        assert_eq!(strip_html(html), "Hello world & co\n\n__Credits__\nLine 'two' <3 A");
        assert_eq!(strip_html("a<p>b</p><p></p><p></p>c"), "a\nb\n\nc");
        assert_eq!(strip_html("AT&T & x"), "AT&T & x");
    }

    #[test]
    fn maps_summary_with_fallbacks() {
        let node = json!({
            "modId": 7847, "name": "BF2022", "author": "", "uploader": { "name": "PG" },
            "summary": "Big <b>mod</b>", "thumbnailUrl": "t.png", "pictureUrl": "p.png",
            "endorsements": 4359, "downloads": 372515, "version": "1.1.2",
            "updatedAt": "2023-05-14T18:35:14Z", "modCategory": { "name": "Gameplay" }
        });
        let summary = map_summary(&node);
        assert_eq!(summary.mod_id, 7847);
        assert_eq!(summary.author, "PG");
        assert_eq!(summary.summary, "Big mod");
        assert_eq!(summary.picture_url.as_deref(), Some("t.png"));
        assert!(summary.likely_server_side);
        assert_eq!(summary.category, "Gameplay");
        assert!(!map_summary(&json!({ "modId": 1, "modCategory": { "name": "Audio" } })).likely_server_side);
    }

    #[test]
    fn maps_files_and_skips_deleted() {
        let main = map_file(&json!({ "fileId": 5, "name": "A", "version": "1", "categoryId": 1, "sizeInBytes": "1569826138", "description": "x<br>y" })).unwrap();
        assert_eq!((main.kind, main.size_bytes, main.description.as_str()), ("main", 1_569_826_138, "x\ny"));
        assert_eq!(map_file(&json!({ "fileId": 6, "categoryId": 3 })).unwrap().kind, "optional");
        assert_eq!(map_file(&json!({ "fileId": 7, "categoryId": 7 })).unwrap().kind, "archived");
        assert!(map_file(&json!({ "fileId": 8, "categoryId": 6 })).is_none());
    }

    #[test]
    fn maps_pages_and_detail() {
        let page = map_search_page(&json!({ "mods": { "totalCount": 9605, "nodes": [{ "modId": 1, "name": "A" }, { "modId": 2, "name": "B" }] } }));
        assert_eq!((page.total, page.mods.len()), (9605, 2));
        let detail = map_detail(&json!({
            "legacyMods": { "nodes": [{ "modId": 9, "name": "M", "description": "d<br>e" }] },
            "modFiles": [{ "fileId": 1, "categoryId": 1 }, { "fileId": 2, "categoryId": 6 }]
        }))
        .unwrap();
        assert_eq!((detail.description.as_str(), detail.files.len()), ("d\ne", 1));
        assert!(map_detail(&json!({ "legacyMods": { "nodes": [] } })).is_none());
    }

    #[test]
    fn file_belongs_checks_id_and_version() {
        let detail = map_detail(&json!({
            "legacyMods": { "nodes": [{ "modId": 9, "name": "M" }] },
            "modFiles": [{ "fileId": 9, "categoryId": 1, "version": " 1.2 " }, { "fileId": 8, "categoryId": 1, "version": "1.0" }]
        }))
        .unwrap();
        assert!(file_belongs(&detail, 9, Some("1.2")).is_ok());
        assert!(file_belongs(&detail, 9, None).is_ok());
        assert!(file_belongs(&detail, 9, Some("1.0")).unwrap_err().contains("different version"));
        assert!(file_belongs(&detail, 7, Some("1.2")).unwrap_err().contains("does not belong"));
    }

    #[test]
    fn browse_variables_follow_query() {
        let query = NexusSearchQuery { text: Some(" kyber ".into()), category_id: Some(7), sort: NexusSort::LastUpdated, offset: 40, per_page: 500 };
        let vars = browse_variables(&query);
        assert_eq!(vars["filter"]["name"][0]["value"], "kyber");
        assert_eq!(vars["filter"]["name"][0]["op"], "WILDCARD");
        assert_eq!(vars["facets"]["categoryName"][0], "Gameplay");
        assert_eq!(vars["sort"]["updatedAt"]["direction"], "DESC");
        assert_eq!((vars["count"].as_u64(), vars["offset"].as_u64()), (Some(50), Some(40)));
        let all = browse_variables(&NexusSearchQuery { text: None, category_id: Some(0), sort: NexusSort::Trending, offset: 0, per_page: 10 });
        assert!(all["facets"].is_null() && all["filter"].get("name").is_none());
        assert!(all["sort"].get("relevance").is_some());
    }

    #[test]
    fn category_table_marks_server_side() {
        let list = categories();
        assert_eq!(list.len(), 13);
        assert!(list.iter().filter(|c| c.likely_server_side).map(|c| c.id).eq([7, 4]));
    }

    #[test]
    fn scrape_finds_matching_version() {
        let html = r#"<dt class="file-expander-header clearfix" data-id="111" data-name="Old" data-version="1.0"></dt>
            <dt class='file-expander-header' data-id='222' data-name='New' data-version=' 1.2 '></dt>
            <dt class="file-expander-header" data-id="444" data-version="12"></dt>
            <dt class="other" data-id="333" data-version="1.2"></dt>"#;
        assert_eq!(find_file_id(html, "1.2"), Some(222));
        assert_eq!(find_file_id(html, "1.0"), Some(111));
        assert_eq!(find_file_id(html, "12"), Some(444));
        assert_eq!(find_file_id(html, "(1.2)"), None);
        assert_eq!(find_file_id(html, "9.9"), None);
        assert_eq!(find_file_id(html, ""), None);
    }
}
