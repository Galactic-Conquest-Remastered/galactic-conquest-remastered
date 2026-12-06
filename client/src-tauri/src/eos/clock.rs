//! Refuses EOS hosting and joining while this PC's clock is far off, and says how to fix it.
//!
//! EOS P2P drops every packet between two players whose clocks are about three hours or more apart, while it still
//! reports the connection as open (measured with the live EOS test's clock fault). Without this check a PC with a wrong
//! clock gets a connection that never carries anything. Each side is held within `MAX_OFF_SECONDS` of Epic's time, so
//! two players who pass are at most twice that apart, well inside what EOS handles.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Epic's API server, which the SDK talks to anyway; only the `Date` header of its answer is read.
const TIME_SOURCE: &str = "https://api.epicgames.dev/";
/// How long the time check may take before EOS goes ahead on this PC's clock.
const CHECK_WITHIN: Duration = Duration::from_secs(5);
/// The furthest this PC's clock may be from Epic's time; EOS breaks at about three hours between two players.
const MAX_OFF_SECONDS: i64 = 3600;
/// Milliseconds in a second.
const MILLIS_PER_SECOND: i64 = 1000;
/// Seconds in a minute.
const MINUTE_SECONDS: i64 = 60;

/// Errors with what to do when this PC's clock is too far from Epic's for EOS to carry data.
///
/// A failed time check is logged and lets EOS go ahead: it never blocks a PC whose clock may be right.
pub async fn check() -> Result<(), String> {
    let offset = match offset_from_epic().await {
        Ok(offset) => offset,
        Err(error) => {
            crate::app_log::warn("eos", &format!("clock check failed ({error}); EOS goes ahead on this PC's clock"));
            return Ok(());
        }
    };
    if offset.abs() <= MAX_OFF_SECONDS {
        crate::app_log::info("eos", &format!("clock check: within {} s of Epic's time", offset.abs()));
        return Ok(());
    }
    crate::app_log::warn("eos", &format!("clock check: this PC's clock is {}; EOS hosting and joining refused", describe(offset)));
    Err(refusal(offset))
}

/// Epic's time minus this PC's, in whole seconds.
async fn offset_from_epic() -> Result<i64, String> {
    let client = reqwest::Client::builder().timeout(CHECK_WITHIN).build().map_err(|error| error.to_string())?;
    let sent = SystemTime::now();
    let response = client.head(TIME_SOURCE).send().await.map_err(|error| error.to_string())?;
    let received = SystemTime::now();
    let date = response
        .headers()
        .get(reqwest::header::DATE)
        .and_then(|value| value.to_str().ok())
        .ok_or("Epic's answer has no date")?;
    let epic = httpdate::parse_http_date(date).map_err(|error| error.to_string())?;
    Ok(offset_seconds(epic, sent, received))
}

/// Epic's time `epic` minus this PC's at the moment Epic answered, given when the request was `sent` and `received`.
fn offset_seconds(epic: SystemTime, sent: SystemTime, received: SystemTime) -> i64 {
    // The Date header is whole seconds, so this is good to about a second, far finer than the limit needs.
    let local = (unix_millis(sent) + unix_millis(received)) / 2;
    (unix_millis(epic) - local) / MILLIS_PER_SECOND
}

/// Milliseconds since 1970, negative before it.
fn unix_millis(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(after) => i64::try_from(after.as_millis()).unwrap_or(i64::MAX),
        Err(before) => -i64::try_from(before.duration().as_millis()).unwrap_or(i64::MAX),
    }
}

/// "2 h 5 min ahead of the real time" for an `offset` of Epic's time minus this PC's.
fn describe(offset: i64) -> String {
    let minutes = whole_minutes(offset);
    let direction = if offset < 0 { "ahead of" } else { "behind" };
    format!("{} h {} min {direction} the real time", minutes / 60, minutes % 60)
}

/// The size of `offset` seconds to the nearest minute; the measured offset is only good to about a second.
fn whole_minutes(offset: i64) -> i64 {
    (offset.abs() + MINUTE_SECONDS / 2) / MINUTE_SECONDS
}

/// The message a player sees when the clock is off by `offset` seconds; it says the clock is wrong, not the time zone.
fn refusal(offset: i64) -> String {
    format!(
        "This PC's clock is wrong: it is {}, so EOS cannot connect. Time zones are not the problem; the clock itself \
         needs fixing. In Windows Settings > Time & language > Date & time, turn on \"Set time automatically\" and press \
         Sync now, then try again.",
        describe(offset)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offset_is_epic_time_minus_this_pcs_at_the_answer() {
        let at = |seconds: u64| UNIX_EPOCH + Duration::from_secs(seconds);
        let local = at(1_800_000_000);
        let fast_by_eight_hours = at(1_800_000_000 + 8 * 3600);
        assert_eq!(offset_seconds(local, local, local + Duration::from_millis(200)), 0);
        assert_eq!(offset_seconds(local, fast_by_eight_hours, fast_by_eight_hours), -8 * 3600);
        assert_eq!(offset_seconds(fast_by_eight_hours, local, local), 8 * 3600);
    }

    #[test]
    fn describes_the_clock_error() {
        assert_eq!(describe(-8 * 3600), "8 h 0 min ahead of the real time");
        assert_eq!(describe(125 * 60), "2 h 5 min behind the real time");
    }

    #[test]
    fn tells_the_player_how_far_off_and_how_to_fix_it() {
        let message = refusal(-8 * 3600);
        assert!(message.starts_with("This PC's clock is wrong: it is 8 h 0 min ahead of the real time, so EOS"), "{message}");
        assert!(message.contains("Time zones are not the problem"), "{message}");
        assert!(message.contains("\"Set time automatically\" and press Sync now"), "{message}");
        assert!(refusal(90 * 60).contains("it is 1 h 30 min behind the real time"));
        assert!(refusal(-(8 * 3600 - 1)).contains("it is 8 h 0 min ahead of the real time"));
    }
}
