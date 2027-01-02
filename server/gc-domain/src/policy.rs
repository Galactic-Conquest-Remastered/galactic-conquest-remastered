//! The one permission table: which actor may issue which command, and in which phases.

use crate::battle::HostStatus;
use crate::command::{Actor, Command};
use crate::phase::PhaseName;
use crate::reject::Reject;

/// Who may issue a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Issuer {
    /// Only the server.
    System,
    /// The bound host seat, or the server.
    HostOrSystem,
    /// Only the bound host seat.
    Host,
    /// The side's commander: a human commander or the AI opponent.
    Commander,
    /// Any seat (each rule then checks the seat itself).
    Seat,
    /// Only the AI opponent.
    Ai,
}

/// The issuer rule for a command.
fn issuer(command: &Command) -> Issuer {
    match command {
        Command::SetBattleHost(HostStatus::Starting)
        | Command::PauseClock
        | Command::ResumeClock
        | Command::ReportBattle { .. } => Issuer::HostOrSystem,
        Command::Tick
        | Command::Presence { .. }
        | Command::Health { .. }
        | Command::BindHost { .. }
        | Command::SetServerMods { .. }
        | Command::SetBattleHost(_)
        | Command::EndByHost { .. }
        | Command::Reload => Issuer::System,
        Command::EditSettings { .. }
        | Command::Kick { .. }
        | Command::Ban { .. }
        | Command::AssignSide { .. }
        | Command::SetCoopSide { .. }
        | Command::SetMods { .. }
        | Command::Start { .. } => Issuer::Host,
        Command::SetOrder { .. }
        | Command::ClearOrder { .. }
        | Command::BuyShip { .. }
        | Command::BuyItem { .. }
        | Command::ConfirmTurn
        | Command::SkipTurn
        | Command::ReopenTurn => Issuer::Commander,
        Command::RememberHunt { .. } => Issuer::Ai,
        _ => Issuer::Seat,
    }
}

/// The phases a command applies in; `None` means every phase.
fn phases(command: &Command) -> Option<&'static [PhaseName]> {
    use PhaseName::{Battle, Lobby, Planning};
    match command {
        Command::SetMods { .. } | Command::SetServerMods { .. } | Command::SetCoopSide { .. } | Command::Start { .. } => {
            Some(&[Lobby])
        }
        // After the start only a late joiner without a side may pick (`Campaign::switch_side`).
        Command::SwitchSide { .. } => Some(&[Lobby, Planning, Battle]),
        Command::SetOrder { .. }
        | Command::RememberHunt { .. }
        | Command::ClearOrder { .. }
        | Command::BuyShip { .. }
        | Command::BuyItem { .. }
        | Command::ConfirmTurn
        | Command::SkipTurn
        | Command::ReopenTurn
        | Command::ShopVote { .. }
        | Command::ClearShopVote
        | Command::FleetVote { .. }
        | Command::HoldVote { .. }
        | Command::CallElection
        | Command::Stand => Some(&[Planning]),
        Command::CastBallot { .. } | Command::HandOver { .. } => Some(&[Planning, Battle]),
        Command::Surrender | Command::WinBattle | Command::ReportBattle { .. } | Command::SetBattleHost(_) => Some(&[Battle]),
        _ => None,
    }
}

/// True for a side's planning moves (orders, shop, votes, elections), which wait while a side has no players.
/// A commander may hand over even then, to leave.
#[must_use]
pub fn is_planning_move(command: &Command) -> bool {
    let seat_keeping = matches!(
        command,
        Command::SwitchSide { .. }
            | Command::Leave
            | Command::SetKyberIdentity { .. }
            | Command::ReportModSync(_)
            | Command::HandOver { .. }
    );
    !seat_keeping
        && matches!(issuer(command), Issuer::Commander | Issuer::Seat | Issuer::Ai)
        && phases(command).is_some_and(|allowed| allowed.contains(&PhaseName::Planning))
}

/// Checks the issuer and phase rules; per-command rules run after this.
///
/// # Errors
/// Returns [`Reject::NotAllowed`] for the wrong issuer or [`Reject::WrongPhase`] for the wrong phase.
pub fn permit(actor: Actor, host: Option<crate::ids::PlayerId>, phase: PhaseName, command: &Command) -> Result<(), Reject> {
    let is_host = matches!(actor, Actor::Player(id) if Some(id) == host);
    let allowed = match issuer(command) {
        Issuer::System => actor == Actor::System,
        Issuer::HostOrSystem => actor == Actor::System || is_host,
        Issuer::Host => is_host,
        Issuer::Commander => matches!(actor, Actor::Player(_) | Actor::Ai(_)),
        Issuer::Seat => matches!(actor, Actor::Player(_)),
        Issuer::Ai => matches!(actor, Actor::Ai(_)),
    };
    if !allowed {
        return Err(Reject::NotAllowed);
    }
    match phases(command) {
        Some(allowed) if !allowed.contains(&phase) => Err(Reject::WrongPhase),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::*;
    use crate::ids::PlayerId;

    const HOST: PlayerId = PlayerId::new(0);
    const GUEST: PlayerId = PlayerId::new(1);

    #[test]
    fn only_the_ai_writes_its_memory_and_never_over_the_wire() {
        let remember = Command::RememberHunt { hunt: crate::hunt::Hunt::default() };
        assert_eq!(permit(Actor::Player(HOST), Some(HOST), PhaseName::Planning, &remember), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::System, Some(HOST), PhaseName::Planning, &remember), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::Ai(Side::B), Some(HOST), PhaseName::Planning, &remember), Ok(()));
        assert!(serde_json::from_str::<Command>(r#"{"type":"rememberHunt","hunt":{}}"#).is_err());
    }

    #[test]
    fn only_the_server_runs_timers() {
        assert_eq!(permit(Actor::Player(HOST), Some(HOST), PhaseName::Planning, &Command::Tick), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::System, Some(HOST), PhaseName::Planning, &Command::Tick), Ok(()));
    }

    #[test]
    fn host_commands_need_the_bound_host_seat() {
        let start = Command::Start { commanders: gc_content::PerSide::default() };
        assert_eq!(permit(Actor::Player(GUEST), Some(HOST), PhaseName::Lobby, &start), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::Player(HOST), Some(HOST), PhaseName::Lobby, &start), Ok(()));
        assert_eq!(permit(Actor::System, Some(HOST), PhaseName::Lobby, &start), Err(Reject::NotAllowed));
    }

    #[test]
    fn battle_results_come_from_the_host_or_the_server() {
        let report = Command::ReportBattle { winner: Side::A, report: crate::battle::Report::default() };
        assert_eq!(permit(Actor::System, None, PhaseName::Battle, &report), Ok(()));
        assert_eq!(permit(Actor::Player(GUEST), Some(HOST), PhaseName::Battle, &report), Err(Reject::NotAllowed));
    }

    #[test]
    fn the_host_may_only_retry_a_battle_server() {
        let ready = Command::SetBattleHost(HostStatus::Ready { server_id: "srv".to_owned() });
        let retry = Command::SetBattleHost(HostStatus::Starting);
        assert_eq!(permit(Actor::Player(HOST), Some(HOST), PhaseName::Battle, &ready), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::Player(HOST), Some(HOST), PhaseName::Battle, &retry), Ok(()));
        assert_eq!(permit(Actor::Player(GUEST), Some(HOST), PhaseName::Battle, &retry), Err(Reject::NotAllowed));
        assert_eq!(permit(Actor::System, Some(HOST), PhaseName::Battle, &ready), Ok(()));
    }

    #[test]
    fn planning_commands_are_refused_outside_planning() {
        assert_eq!(permit(Actor::Player(GUEST), None, PhaseName::Lobby, &Command::ConfirmTurn), Err(Reject::WrongPhase));
    }

    #[test]
    fn the_ai_may_only_command() {
        assert_eq!(permit(Actor::Ai(Side::B), None, PhaseName::Planning, &Command::ConfirmTurn), Ok(()));
        assert_eq!(permit(Actor::Ai(Side::B), None, PhaseName::Planning, &Command::CallElection), Err(Reject::NotAllowed));
    }
}
