//! Reads the plugin's match events and turns a match end into a battle report.

use std::collections::BTreeMap;

use gc_content::{PerSide, Side};
use gc_domain::{PlayerId, PlayerStat, Report, Roster};
use serde::{Deserialize, Serialize};

use crate::plan::Armed;

/// Prefix of the log line the plugin prints with each event.
pub const LOG_MARKER: &str = "GC_EVENT ";

/// One player line the plugin reports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerLine {
    /// Persona name.
    pub persona_name: String,
    /// Kyber user id.
    #[serde(default)]
    pub kyber_user_id: Option<String>,
    /// Kills.
    #[serde(default)]
    pub kills: Option<u32>,
    /// Eliminations.
    pub eliminations: u32,
    /// Deaths.
    pub deaths: u32,
    /// Assists.
    #[serde(default)]
    pub assists: Option<u32>,
    /// Score.
    #[serde(default)]
    pub score: Option<u32>,
    /// Scoreboard place.
    #[serde(default)]
    pub placement: Option<u32>,
    /// True for bots (ignored).
    #[serde(default)]
    pub is_bot: Option<bool>,
    /// Seat id the plugin matched, if any.
    #[serde(default, rename = "playerID")]
    pub player_id: Option<String>,
}

/// What kind of event the plugin sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    /// The match ended.
    MatchEnd,
    /// A periodic stats snapshot.
    Stats,
    /// The match ended without a result (the host left for the menu, the map changed, the game crashed).
    MatchAbort,
}

/// A plugin event body (`POST /gc/kyber/event` or a `GC_EVENT` log line).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEvent {
    /// Event kind.
    pub kind: Kind,
    /// Match id it belongs to.
    pub match_key: String,
    /// Match length.
    #[serde(default)]
    pub duration_seconds: Option<f64>,
    /// Winning Kyber team.
    #[serde(default)]
    pub winner_team: Option<u32>,
    /// True on a tie.
    #[serde(default)]
    pub tie: Option<bool>,
    /// Limited stock that died, per side.
    #[serde(default)]
    pub reinforcements_used: Option<Used>,
    /// Bot quota that died, per side.
    #[serde(default)]
    pub bot_reinforcements_used: Option<Used>,
    /// Human and bot lines; an abort carries none.
    #[serde(default)]
    pub players: Vec<PlayerLine>,
}

/// Consumed stock per side.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Used {
    /// Side `a`.
    #[serde(default)]
    pub a: BTreeMap<String, u32>,
    /// Side `b`.
    #[serde(default)]
    pub b: BTreeMap<String, u32>,
}

/// What an event means for the campaign.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// A winner and the report to apply.
    Result {
        /// The winning side.
        winner: Side,
        /// Stats and consumed stock.
        report: Report,
    },
    /// The match ended without a winner (tie or unknown team).
    NoWinner,
    /// A stats snapshot; nothing to apply.
    Stats,
    /// The match ended without a result; the battle should be offered again.
    Aborted,
}

/// A body that is not a valid plugin event.
#[derive(Debug, thiserror::Error)]
#[error("invalid plugin event: {0}")]
pub struct BadEvent(#[from] serde_json::Error);

/// Parses an event body.
///
/// # Errors
/// Returns [`BadEvent`] for malformed or out-of-range JSON.
pub fn parse(body: &str) -> Result<PluginEvent, BadEvent> {
    let value: serde_json::Value = serde_json::from_str(body)?;
    if value.get("kind").and_then(serde_json::Value::as_str) == Some("match-end") && value.get("players").is_none() {
        return Err(BadEvent(<serde_json::Error as serde::de::Error>::missing_field("players")));
    }
    Ok(serde_json::from_value(value)?)
}

/// The event JSON carried by a plugin log line, if the line has the marker.
#[must_use]
pub fn from_log_line(line: &str) -> Option<&str> {
    line.find(LOG_MARKER).map(|at| line[at + LOG_MARKER.len()..].trim())
}

/// Interprets an event for the armed match; human lines are matched to seats, bots and unknowns dropped.
#[must_use]
pub fn interpret(event: &PluginEvent, armed: &Armed, roster: &Roster) -> Outcome {
    match event.kind {
        Kind::Stats => return Outcome::Stats,
        Kind::MatchAbort => return Outcome::Aborted,
        Kind::MatchEnd => {}
    }
    let winner = event.winner_team.filter(|_| event.tie != Some(true)).and_then(|team| armed.teams.get(&team).copied());
    let Some(winner) = winner else { return Outcome::NoWinner };
    let players = event
        .players
        .iter()
        .filter(|line| line.is_bot != Some(true))
        .filter_map(|line| {
            let seat = roster.match_battle_player(line.kyber_user_id.as_deref(), Some(&line.persona_name)).or_else(|| {
                line.player_id.as_deref().and_then(|id| id.trim().parse::<PlayerId>().ok()).filter(|id| roster.contains(*id))
            })?;
            Some(PlayerStat {
                player: seat,
                kills: line.kills,
                assists: line.assists,
                eliminations: line.eliminations,
                deaths: line.deaths,
                score: line.score,
                placement: line.placement.filter(|place| *place >= 1),
            })
        })
        .collect();
    let used = event.reinforcements_used.clone().unwrap_or_default();
    let bot_used = event.bot_reinforcements_used.clone().unwrap_or_default();
    Outcome::Result {
        winner,
        report: Report {
            duration_seconds: event.duration_seconds,
            players,
            used: PerSide::new(used.a, used.b),
            bot_used: PerSide::new(bot_used.a, bot_used.b),
            fight: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn armed() -> Armed {
        Armed { match_key: "k".into(), secret: "s".into(), teams: BTreeMap::from([(1, Side::B), (2, Side::A)]) }
    }

    #[test]
    fn maps_the_winning_team_through_the_armed_table() {
        let event = parse(r#"{"kind":"match-end","matchKey":"k","winnerTeam":1,"players":[]}"#).unwrap();
        assert!(matches!(interpret(&event, &armed(), &Roster::default()), Outcome::Result { winner: Side::B, .. }));
    }

    #[test]
    fn a_tie_or_unknown_team_has_no_winner() {
        let tie = parse(r#"{"kind":"match-end","matchKey":"k","winnerTeam":1,"tie":true,"players":[]}"#).unwrap();
        let unknown = parse(r#"{"kind":"match-end","matchKey":"k","winnerTeam":7,"players":[]}"#).unwrap();
        assert_eq!(interpret(&tie, &armed(), &Roster::default()), Outcome::NoWinner);
        assert_eq!(interpret(&unknown, &armed(), &Roster::default()), Outcome::NoWinner);
    }

    #[test]
    fn rejects_negative_counts_and_missing_fields() {
        assert!(parse(r#"{"kind":"match-end","matchKey":"k","players":[{"personaName":"x","eliminations":-1,"deaths":0}]}"#).is_err());
        assert!(parse(r#"{"kind":"nope","matchKey":"k","players":[]}"#).is_err());
    }

    #[test]
    fn unknown_seats_and_bots_are_dropped() {
        let event = parse(
            r#"{"kind":"match-end","matchKey":"k","winnerTeam":2,"players":[
                {"personaName":"bot","eliminations":1,"deaths":0,"isBot":true},
                {"personaName":"ghost","eliminations":1,"deaths":0,"playerID":"__proto__"}
            ]}"#,
        )
        .unwrap();
        let Outcome::Result { report, .. } = interpret(&event, &armed(), &Roster::default()) else { panic!() };
        assert_eq!(report.players, [] as [gc_domain::PlayerStat; 0]);
    }

    #[test]
    fn finds_the_json_after_the_log_marker() {
        assert_eq!(from_log_line("[Kyber] GC_EVENT {\"a\":1} "), Some("{\"a\":1}"));
        assert_eq!(from_log_line("nothing here"), None);
    }
}
