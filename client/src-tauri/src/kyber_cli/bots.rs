// Holds the bot fill for the whole battle. One write before the mode is up does not spawn anyone.
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use super::grpc;
use super::module_log::{follow_log, newest_log_now, read_new, take_lines, LogCursor};

const MODE_QUIET: Duration = Duration::from_secs(4);
const LEVEL_FALLBACK: Duration = Duration::from_secs(20);
const GIVE_UP: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_millis(250);
const HOLD_EVERY: Duration = Duration::from_secs(5);
const HOLD_FOR: Duration = Duration::from_secs(30 * 60);
const HOLD_FAILS: u32 = 4;

static FILL_GENERATION: AtomicU64 = AtomicU64::new(0);

// Half the server cap on each team, never above the launcher's per-team limit.
pub fn bot_fill_commands(max_players: u32) -> [String; 2] {
    let capped = max_players.min(64);
    let team1 = (capped / 2).min(32);
    let team2 = capped.saturating_sub(team1).min(32);
    [
        format!("AutoPlayers.ForceFillGameplayBotsTeam1 {team1}"),
        format!("AutoPlayers.ForceFillGameplayBotsTeam2 {team2}"),
    ]
}

// Count plus the flags that make the count spawn players. ForceFill alone was accepted and did not.
pub fn fill_commands(max_players: u32) -> Vec<String> {
    let mut commands = vec![
        "AutoPlayers.AllowAddAutoFillPlayers 1".to_string(),
        "AutoPlayers.ForceApplyGameplayBotsCount 1".to_string(),
        "AutoPlayers.UpdateAI 1".to_string(),
    ];
    commands.extend(bot_fill_commands(max_players));
    commands
}

// Cancels an in-flight fill and returns the id for the next one.
pub fn begin() -> u64 {
    FILL_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

// Watches the log, then holds the fill until the next battle or the game closes.
pub fn spawn_fill(generation: u64, port: u16, max_players: u32, cursor: LogCursor) {
    let _ = thread::Builder::new()
        .name("kyber-bot-fill".to_string())
        .spawn(move || fill_when_ready(generation, port, max_players, cursor));
}

// True while this fill is still the latest battle start.
fn still_current(generation: u64) -> bool {
    FILL_GENERATION.load(Ordering::SeqCst) == generation
}

// Blocks until the mode is up, then keeps the fill applied for the battle.
fn fill_when_ready(generation: u64, port: u16, max_players: u32, mut cursor: LogCursor) {
    let started = Instant::now();
    let mut watch = FillWatch::new();
    let mut pending = String::new();
    while still_current(generation) && started.elapsed() < GIVE_UP {
        if follow_log(&mut cursor, newest_log_now()) {
            pending.clear();
        }
        if let Some(path) = cursor.path.clone() {
            if let Some(chunk) = read_new(&path, &mut cursor.offset) {
                for line in take_lines(&mut pending, &chunk) {
                    if watch.observe(&line, Instant::now()) {
                        hold_fill(generation, port, max_players);
                        return;
                    }
                }
            }
        }
        if watch.poll(Instant::now()) {
            hold_fill(generation, port, max_players);
            return;
        }
        thread::sleep(POLL);
    }
}

// Re-applies the fill until the next battle, the game port dies, or the hold window ends.
fn hold_fill(generation: u64, port: u16, max_players: u32) {
    let started = Instant::now();
    let commands = fill_commands(max_players);
    let mut failures = 0;
    let mut announced = false;
    while still_current(generation) && started.elapsed() < HOLD_FOR {
        match send_once(generation, port, &commands) {
            Send::Applied => {
                failures = 0;
                if !announced {
                    announced = true;
                    eprintln!("[kyber] bot fill holding");
                }
            }
            Send::Stopped => return,
            Send::Failed => {
                failures += 1;
                if failures >= HOLD_FAILS {
                    return;
                }
            }
        }
        thread::sleep(HOLD_EVERY);
    }
}

enum Send {
    Applied,
    Stopped,
    Failed,
}

// One pass of the fill commands.
fn send_once(generation: u64, port: u16, commands: &[String]) -> Send {
    if !still_current(generation) {
        return Send::Stopped;
    }
    for command in commands {
        if !still_current(generation) {
            return Send::Stopped;
        }
        if let Err(error) = grpc::run_command(port, command) {
            eprintln!("[kyber] bot fill failed: {error}");
            return Send::Failed;
        }
    }
    Send::Applied
}

// Decides when mode bundles have finished, which is when ForceFill sticks.
struct FillWatch {
    level_at: Option<Instant>,
    last_bundle: Option<Instant>,
    sent: bool,
}

impl FillWatch {
    // Nothing seen yet.
    fn new() -> Self {
        Self {
            level_at: None,
            last_bundle: None,
            sent: false,
        }
    }

    // One log line. True once, when the fill should be sent.
    fn observe(&mut self, line: &str, now: Instant) -> bool {
        if self.sent {
            return false;
        }
        if self.level_at.is_none() && line.contains("Level loaded, executing startup commands") {
            self.level_at = Some(now);
        }
        if self.level_at.is_some() && line.contains("Loading bundle Levels/") {
            self.last_bundle = Some(now);
        }
        self.ready(now)
    }

    // Lets the quiet timer elapse when the log is idle.
    fn poll(&mut self, now: Instant) -> bool {
        if self.sent {
            return false;
        }
        self.ready(now)
    }

    // Mode bundles went quiet, or the level never streamed a sublevel.
    fn ready(&mut self, now: Instant) -> bool {
        let Some(level_at) = self.level_at else {
            return false;
        };
        let quiet = self
            .last_bundle
            .is_some_and(|at| now.saturating_duration_since(at) >= MODE_QUIET);
        let fallback = self.last_bundle.is_none() && now.saturating_duration_since(level_at) >= LEVEL_FALLBACK;
        if quiet || fallback {
            self.sent = true;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 40 seats is 20 and 20. The per-team ceiling is 32.
    #[test]
    fn splits_the_server_cap_across_both_teams() {
        assert_eq!(
            bot_fill_commands(40),
            [
                "AutoPlayers.ForceFillGameplayBotsTeam1 20".to_string(),
                "AutoPlayers.ForceFillGameplayBotsTeam2 20".to_string(),
            ]
        );
        assert_eq!(
            bot_fill_commands(64)[0],
            "AutoPlayers.ForceFillGameplayBotsTeam1 32"
        );
        assert_eq!(
            bot_fill_commands(1)[1],
            "AutoPlayers.ForceFillGameplayBotsTeam2 1"
        );
    }

    // The level-loaded line alone is the lobby. Mode bundles come after it.
    #[test]
    fn waits_until_mode_bundles_go_quiet() {
        let start = Instant::now();
        let mut watch = FillWatch::new();
        assert!(!watch.observe(
            "[Server] Level loaded, executing startup commands",
            start
        ));
        assert!(!watch.observe(
            "[ModLoader] Loading bundle Levels/MP/Naboo_01/GameModes (1) into compartment 10",
            start + Duration::from_millis(400)
        ));
        assert!(!watch.poll(start + Duration::from_secs(2)));
        assert!(watch.poll(start + Duration::from_millis(400) + MODE_QUIET));
        assert!(!watch.poll(start + Duration::from_secs(30)));
    }

    // A later bundle resets the quiet timer.
    #[test]
    fn a_late_bundle_delays_the_fill() {
        let start = Instant::now();
        let mut watch = FillWatch::new();
        watch.observe("[Server] Level loaded, executing startup commands", start);
        watch.observe(
            "[ModLoader] Loading bundle Levels/MP/Naboo_01/GameModes",
            start + Duration::from_secs(1),
        );
        assert!(!watch.poll(start + Duration::from_secs(4)));
        assert!(!watch.observe(
            "[ModLoader] Loading bundle Levels/MP/Naboo_01/FantasyBattle",
            start + Duration::from_secs(4)
        ));
        assert!(watch.poll(start + Duration::from_secs(4) + MODE_QUIET));
    }

    // Bundles from the previous battle are not a signal.
    #[test]
    fn ignores_bundles_from_before_this_level() {
        let start = Instant::now();
        let mut watch = FillWatch::new();
        assert!(!watch.observe(
            "[ModLoader] Loading bundle Levels/MP/Naboo_01/GameModes",
            start
        ));
        assert!(!watch.poll(start + MODE_QUIET + Duration::from_secs(1)));
    }

    // A level with no extra sublevel still gets a fill.
    #[test]
    fn sends_when_the_level_never_streams_a_sublevel() {
        let start = Instant::now();
        let mut watch = FillWatch::new();
        watch.observe("[Server] Level loaded, executing startup commands", start);
        assert!(!watch.poll(start + Duration::from_secs(10)));
        assert!(watch.poll(start + LEVEL_FALLBACK));
    }

    // The count is applied only when the add and apply flags are on.
    #[test]
    fn fill_turns_on_the_gates_and_both_teams() {
        let commands = fill_commands(40);
        assert_eq!(
            commands,
            vec![
                "AutoPlayers.AllowAddAutoFillPlayers 1".to_string(),
                "AutoPlayers.ForceApplyGameplayBotsCount 1".to_string(),
                "AutoPlayers.UpdateAI 1".to_string(),
                "AutoPlayers.ForceFillGameplayBotsTeam1 20".to_string(),
                "AutoPlayers.ForceFillGameplayBotsTeam2 20".to_string(),
            ]
        );
    }

}
