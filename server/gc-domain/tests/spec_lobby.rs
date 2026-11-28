//! Ported spec (server/src/game/spec/lobby + admin): seats, names, sides, bans, start, commanders, host moves.

mod support;

use gc_content::{PerSide, Side};
use gc_domain::{Actor, Command, ModEntry, ModSync, PhaseName, PlayerId, Reject, Role, SyncStatus};
use serde_json::{Map, Value, json};
use support::{Driver, Options, Seat, alternating, seat};

/// A lobby with the given seats (host is the first).
fn lobby(seats: Vec<Seat>) -> Driver {
    Driver::lobby(&Options {
        seats,
        ..Options::default()
    })
}

/// A lobby with the given settings over the default two seats.
fn lobby_with(settings: Value) -> Driver {
    Driver::lobby(&Options {
        settings,
        ..Options::default()
    })
}

/// A settings patch from JSON.
fn patch(value: Value) -> Command {
    let Value::Object(map) = value else {
        panic!("patch must be an object")
    };
    Command::EditSettings { patch: map }
}

/// A valid mod row.
fn module(name: &str, version: &str) -> ModEntry {
    ModEntry {
        name: name.into(),
        version: version.into(),
        nexus_mod_id: Some(1),
        nexus_file_id: Some(2),
        file_size: None,
        picture_url: None,
    }
}

#[test]
fn a_new_seat_joins_on_the_thinner_side_with_ties_going_to_a() {
    let mut d = lobby(Vec::new());
    for id in 0..3 {
        d.ok(
            id,
            Command::Join {
                name: format!("N{id}"),
            },
        );
    }
    let side = |d: &Driver, id: u32| d.campaign.roster().get(PlayerId::new(id)).unwrap().side;
    assert_eq!(
        (side(&d, 0), side(&d, 1), side(&d, 2)),
        (Some(Side::A), Some(Side::B), Some(Side::A))
    );
}

#[test]
fn the_display_name_is_trimmed_before_it_is_stored() {
    let mut d = lobby(Vec::new());
    d.ok(
        0,
        Command::Join {
            name: "  Ada  ".into(),
        },
    );
    assert_eq!(
        d.campaign.roster().get(PlayerId::new(0)).unwrap().name,
        "Ada"
    );
}

#[test]
fn names_that_are_empty_too_long_or_carry_control_characters_are_rejected() {
    for name in [
        "",
        "    ",
        &"x".repeat(33),
        "Ada\nBen",
        "Ada\u{0}",
        "Ada\u{7f}",
    ] {
        let mut d = lobby(Vec::new());
        assert_eq!(
            d.player(
                0,
                Command::Join {
                    name: name.to_owned()
                }
            ),
            Err(Reject::BadName),
            "{name:?}"
        );
    }
}

#[test]
fn a_32_character_name_is_the_longest_accepted_and_unicode_is_kept_verbatim() {
    let mut d = lobby(Vec::new());
    assert!(
        d.player(
            0,
            Command::Join {
                name: "x".repeat(32)
            }
        )
        .is_ok()
    );
    d.ok(
        1,
        Command::Join {
            name: "Ålder 🚀 ダース".into(),
        },
    );
    assert_eq!(
        d.campaign.roster().get(PlayerId::new(1)).unwrap().name,
        "Ålder 🚀 ダース"
    );
}

#[test]
fn the_same_seat_cannot_join_twice() {
    let mut d = lobby(vec![seat(0, Side::A)]);
    assert_eq!(
        d.player(
            0,
            Command::Join {
                name: "Again".into()
            }
        ),
        Err(Reject::AlreadyJoined)
    );
}

#[test]
fn a_ban_removes_the_seat() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    assert!(!d.campaign.roster().contains(PlayerId::new(1)));
}

#[test]
fn banning_an_unknown_seat_is_refused() {
    let mut d = lobby(vec![seat(0, Side::A)]);
    assert_eq!(
        d.player(
            0,
            Command::Ban {
                player: PlayerId::new(7)
            }
        ),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn a_banned_kyber_account_loses_its_new_seat_when_it_reports_itself() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(1, identity("555"));
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    d.ok(
        2,
        Command::Join {
            name: "Back".into(),
        },
    );
    d.ok(2, identity(" 555 "));
    assert!(!d.campaign.roster().contains(PlayerId::new(2)));
}

#[test]
fn another_kyber_account_keeps_its_seat_after_a_ban() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(1, identity("555"));
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    d.ok(
        2,
        Command::Join {
            name: "Other".into(),
        },
    );
    d.ok(2, identity("556"));
    assert!(d.campaign.roster().contains(PlayerId::new(2)));
}

#[test]
fn a_ban_survives_saving_and_loading_the_campaign() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(1, identity("555"));
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    d.campaign = serde_json::from_value(serde_json::to_value(&d.campaign).unwrap()).unwrap();
    d.ok(
        2,
        Command::Join {
            name: "Back".into(),
        },
    );
    d.ok(2, identity("555"));
    assert!(!d.campaign.roster().contains(PlayerId::new(2)));
}

#[test]
fn a_saved_campaign_holds_no_raw_kyber_id_of_a_banned_player() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(1, identity("8675309"));
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    assert!(
        !serde_json::to_string(&d.campaign)
            .unwrap()
            .contains("8675309")
    );
}

#[test]
fn a_ban_in_one_campaign_does_not_bar_the_account_in_another() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B)]);
    d.ok(1, identity("555"));
    d.ok(
        0,
        Command::Ban {
            player: PlayerId::new(1),
        },
    );
    let mut other = lobby(vec![seat(0, Side::A)]);
    other.ok(
        1,
        Command::Join {
            name: "Elsewhere".into(),
        },
    );
    other.ok(1, identity("555"));
    assert!(other.campaign.roster().contains(PlayerId::new(1)));
}

/// A Kyber identity report for user id `user_id`.
fn identity(user_id: &str) -> Command {
    Command::SetKyberIdentity {
        user_id: user_id.to_owned(),
        persona: "Persona".to_owned(),
    }
}

#[test]
fn joining_is_refused_once_max_players_players_are_seated() {
    let mut d = Driver::lobby(&Options {
        settings: json!({ "maxPlayers": 2 }),
        seats: Vec::new(),
        host: None,
        ..Options::default()
    });
    d.ok(0, Command::Join { name: "A".into() });
    d.ok(1, Command::Join { name: "B".into() });
    assert_eq!(
        d.player(2, Command::Join { name: "C".into() }),
        Err(Reject::Full)
    );
}

/// A lobby capped at four players, two on side `a` and one on side `b`.
fn two_a_one_b() -> Driver {
    Driver::lobby(&Options {
        settings: json!({ "maxPlayers": 4 }),
        seats: vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::A)],
        ..Options::default()
    })
}

#[test]
fn a_side_holds_at_most_half_of_max_players() {
    let mut d = two_a_one_b();
    assert_eq!(d.player(1, Command::SwitchSide { side: Side::A }), Err(Reject::SideFull));
    d.ok(2, Command::SwitchSide { side: Side::A });
    d.ok(2, Command::SwitchSide { side: Side::B });
    assert_eq!(d.player(0, Command::SwitchSide { side: Side::B }), Err(Reject::SideFull));
}

#[test]
fn the_host_cannot_move_a_player_onto_a_full_side() {
    let mut d = two_a_one_b();
    assert_eq!(
        d.player(0, Command::AssignSide { player: PlayerId::new(1), side: Some(Side::A) }),
        Err(Reject::SideFull)
    );
    d.ok(0, Command::AssignSide { player: PlayerId::new(2), side: Some(Side::B) });
}

#[test]
fn a_seat_the_host_moves_to_observers_cannot_pick_a_side_until_the_host_moves_it_back() {
    let mut d = two_a_one_b();
    d.ok(0, Command::AssignSide { player: PlayerId::new(2), side: None });
    let role = |d: &Driver| d.campaign.roster().get(PlayerId::new(2)).unwrap().role;
    assert_eq!(role(&d), Role::Observer);
    assert_eq!(d.player(2, Command::SwitchSide { side: Side::B }), Err(Reject::NotOnSide));
    d.ok(0, Command::AssignSide { player: PlayerId::new(2), side: Some(Side::B) });
    assert_eq!(role(&d), Role::Player);
    d.ok(2, Command::SwitchSide { side: Side::A });
}

#[test]
fn max_players_cannot_drop_below_twice_a_sides_player_count() {
    let mut d = two_a_one_b();
    assert!(matches!(d.player(0, patch(json!({ "maxPlayers": 2 }))), Err(Reject::BadSettings(_))));
    d.ok(0, patch(json!({ "maxPlayers": 6 })));
}

#[test]
fn a_late_joiner_is_put_on_the_thinner_side_and_cannot_switch_by_default() {
    let mut d = Driver::started(&Options::default());
    d.ok(5, Command::Join { name: "Late".into() });
    let late = d.campaign.roster().get(PlayerId::new(5)).map(|player| player.side);
    assert_eq!(late, Some(Some(Side::A)));
    assert_eq!(d.player(5, Command::SwitchSide { side: Side::B }), Err(Reject::WrongPhase));
}

#[test]
fn an_offline_seat_does_not_count_when_a_late_joiner_is_balanced() {
    let mut d = Driver::started(&Options::default());
    d.system(Command::Presence { player: PlayerId::new(1), connected: false }).unwrap();
    d.ok(5, Command::Join { name: "Late".into() });
    assert_eq!(d.campaign.roster().get(PlayerId::new(5)).map(|player| player.side), Some(Some(Side::B)));
}

#[test]
fn a_late_joiner_picks_a_side_once_when_players_choose() {
    let options = Options { settings: json!({ "lateJoin": "player-chooses" }), ..Options::default() };
    let mut d = Driver::started(&options);
    d.ok(5, Command::Join { name: "Late".into() });
    assert_eq!(d.campaign.roster().get(PlayerId::new(5)).map(|player| player.side), Some(None));
    d.ok(5, Command::SwitchSide { side: Side::B });
    assert_eq!(d.campaign.roster().get(PlayerId::new(5)).map(|player| player.side), Some(Some(Side::B)));
    assert_eq!(d.player(5, Command::SwitchSide { side: Side::A }), Err(Reject::WrongPhase));
}

#[test]
fn a_late_joiner_alone_on_a_side_becomes_its_commander() {
    let mut d = Driver::started(&Options::default());
    d.ok(1, Command::Leave);
    d.ok(5, Command::Join { name: "Late".into() });
    assert_eq!(d.campaign.office(Side::B).commander(), Some(PlayerId::new(5)));
}

#[test]
fn a_player_may_pick_either_side_in_the_lobby_even_if_it_unbalances_the_teams() {
    let mut d = lobby(alternating(2));
    d.ok(1, Command::SwitchSide { side: Side::A });
    assert_eq!(d.campaign.roster().members(Side::A).len(), 2);
}

#[test]
fn switching_side_is_refused_after_the_start_and_for_unknown_seats() {
    let mut d = Driver::started(&Options::default());
    assert_eq!(
        d.player(0, Command::SwitchSide { side: Side::B }),
        Err(Reject::WrongPhase)
    );
    let mut lobby = lobby(alternating(2));
    assert_eq!(
        lobby.player(9, Command::SwitchSide { side: Side::B }),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn leaving_removes_the_seat_and_it_may_rejoin_in_the_lobby() {
    let mut d = lobby(alternating(2));
    d.ok(1, Command::Leave);
    assert!(!d.campaign.roster().contains(PlayerId::new(1)));
    assert!(
        d.player(
            1,
            Command::Join {
                name: "Back".into()
            }
        )
        .is_ok()
    );
}

#[test]
fn a_seat_that_is_not_in_the_roster_cannot_leave() {
    let mut d = lobby(alternating(2));
    assert_eq!(d.player(4, Command::Leave), Err(Reject::UnknownPlayer));
}

#[test]
fn only_the_host_may_start_and_never_the_system_seat() {
    let mut d = lobby(alternating(2));
    let start = || Command::Start {
        commanders: PerSide::default(),
    };
    assert_eq!(d.player(1, start()), Err(Reject::NotAllowed));
    assert_eq!(d.system(start()), Err(Reject::NotAllowed));
    assert_eq!(d.phase(), PhaseName::Lobby);
}

#[test]
fn start_is_refused_while_a_side_has_no_player() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::A)]);
    assert_eq!(
        d.player(
            0,
            Command::Start {
                commanders: PerSide::default()
            }
        ),
        Err(Reject::NotEnoughPlayers)
    );
}

#[test]
fn start_opens_turn_one_planning_with_a_full_deadline_and_cannot_run_twice() {
    let mut d = Driver::started(&Options::default());
    assert_eq!(
        (d.campaign.turn().number, d.phase()),
        (1, PhaseName::Planning)
    );
    let view = d
        .campaign
        .view(gc_domain::Viewer::Seat(PlayerId::new(0)), d.now());
    assert_eq!(
        view.clock.unwrap().deadline,
        Some(
            d.now()
                .plus_seconds(gc_content::Balance::shipped().turn_seconds)
        )
    );
    assert_eq!(
        d.player(
            0,
            Command::Start {
                commanders: PerSide::default()
            }
        ),
        Err(Reject::WrongPhase)
    );
}

#[test]
fn a_one_player_side_has_that_player_as_commander() {
    let d = Driver::started(&Options::default());
    assert_eq!(
        (d.commander_seat(Side::A), d.commander_seat(Side::B)),
        (0, 1)
    );
}

#[test]
fn the_host_commands_their_own_crowded_side() {
    let mut d = Driver::lobby(&Options {
        seats: vec![seat(5, Side::A), seat(3, Side::A), seat(1, Side::B)],
        ..Options::default()
    });
    d.ok(
        5,
        Command::Start {
            commanders: PerSide::default(),
        },
    );
    assert_eq!(d.commander_seat(Side::A), 5);
}

#[test]
fn a_named_commander_seats_on_a_crowded_side_the_host_is_not_on() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::B)]);
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(2))),
        },
    );
    assert_eq!(d.commander_seat(Side::B), 2);
}

#[test]
fn naming_a_commander_who_is_not_on_that_side_refuses_the_start() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::B)]);
    let named = PerSide::new(None, Some(PlayerId::new(0)));
    assert_eq!(
        d.player(0, Command::Start { commanders: named }),
        Err(Reject::BadCommanderPick)
    );
    assert_eq!(d.phase(), PhaseName::Lobby);
}

#[test]
fn with_nobody_named_a_crowded_side_gets_its_earliest_member() {
    let mut d = lobby(vec![seat(0, Side::A), seat(12, Side::B), seat(2, Side::B)]);
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::default(),
        },
    );
    assert_eq!(d.commander_seat(Side::B), 2);
}

#[test]
fn host_only_commands_are_refused_for_players_and_the_system_and_change_nothing() {
    let commands = [
        patch(json!({ "name": "x" })),
        Command::Kick {
            player: PlayerId::new(0),
        },
        Command::Ban {
            player: PlayerId::new(0),
        },
        Command::AssignSide {
            player: PlayerId::new(0),
            side: Some(Side::B),
        },
        Command::SetMods { mods: Vec::new() },
        Command::Start {
            commanders: PerSide::default(),
        },
    ];
    for command in commands {
        let mut d = lobby(alternating(2));
        let before = d.campaign.clone();
        assert_eq!(
            d.player(1, command.clone()),
            Err(Reject::NotAllowed),
            "{command:?}"
        );
        assert_eq!(
            d.system(command.clone()),
            Err(Reject::NotAllowed),
            "{command:?}"
        );
        assert_eq!(d.campaign, before);
    }
}

#[test]
fn system_only_commands_are_refused_for_the_host_and_players() {
    let commands = [
        Command::Tick,
        Command::Presence {
            player: PlayerId::new(1),
            connected: false,
        },
        Command::BindHost {
            player: PlayerId::new(1),
        },
        Command::SetServerMods { mods: Vec::new() },
        Command::EndByHost {
            name: Some("Mallory".into()),
        },
    ];
    for command in commands {
        let mut d = lobby(alternating(2));
        assert_eq!(
            d.player(0, command.clone()),
            Err(Reject::NotAllowed),
            "{command:?}"
        );
        assert_eq!(
            d.player(1, command.clone()),
            Err(Reject::NotAllowed),
            "{command:?}"
        );
    }
}

#[test]
fn a_player_cannot_make_themselves_host() {
    let mut d = lobby(alternating(2));
    assert_eq!(
        d.player(
            1,
            Command::BindHost {
                player: PlayerId::new(1)
            }
        ),
        Err(Reject::NotAllowed)
    );
    assert_eq!(d.host(), PlayerId::new(0));
}

#[test]
fn the_ai_cannot_issue_host_or_seat_commands() {
    let mut d = Driver::lobby(&Options {
        singleplayer: true,
        seats: vec![seat(0, Side::A)],
        ..Options::default()
    });
    assert_eq!(
        d.send(Actor::Ai(Side::B), patch(json!({ "name": "x" }))),
        Err(Reject::NotAllowed)
    );
    assert_eq!(
        d.send(Actor::Ai(Side::B), Command::Join { name: "Bot".into() }),
        Err(Reject::NotAllowed)
    );
}

#[test]
fn the_hosts_patch_merges_into_settings() {
    let mut d = lobby(alternating(2));
    d.ok(
        0,
        patch(json!({ "name": "Outer Rim", "gameplay": { "turnSeconds": 120 } })),
    );
    let settings = &d.campaign.meta().settings;
    assert_eq!(
        (
            settings.name.as_str(),
            settings.gameplay.turn_seconds,
            settings.gameplay.max_ships
        ),
        ("Outer Rim", 120, 3)
    );
}

#[test]
fn invalid_settings_patches_are_rejected_and_change_nothing() {
    let patches = [
        json!({ "galaxyId": "nowhere" }),
        json!({ "galaxyId": "Bad Id" }),
        json!({ "factions": { "b": "rebel-alliance" } }),
        json!({ "factions": { "a": "jawas" } }),
        json!({ "maxPlayers": 1 }),
        json!({ "maxPlayers": 66 }),
        json!({ "maxPlayers": 7 }),
        json!({ "battleSize": "huge" }),
        json!({ "gameplay": { "turnSeconds": -1 } }),
        json!({ "gameplay": { "turnSeconds": 1.5 } }),
        json!({ "gameplay": { "turnSeconds": 3601 } }),
        json!({ "gameplay": { "maxShips": 0 } }),
        json!({ "gameplay": { "maxShips": 17 } }),
        json!({ "gameplay": { "scale": 0 } }),
        json!({ "gameplay": { "winReward": -1 } }),
        json!({ "gameplay": { "scale": "NaN" } }),
        json!({ "gameplay": { "tiers": { "gun-tier": [0, 1] } } }),
        json!({ "gameplay": { "elections": { "quorumPercent": 101 } } }),
        json!({ "winCondition": "most-kills" }),
    ];
    for value in patches {
        let mut d = lobby(alternating(2));
        let before = d.campaign.clone();
        assert!(
            matches!(
                d.player(0, patch(value.clone())),
                Err(Reject::BadSettings(_))
            ),
            "{value}"
        );
        assert_eq!(d.campaign, before, "{value}");
    }
}

#[test]
fn a_mods_key_in_a_settings_patch_never_changes_the_mod_list() {
    let mut d = lobby(alternating(2));
    let sneaky = json!({ "name": "N", "mods": [{ "name": "Sneaky", "version": "1", "nexusModId": 1, "nexusFileId": 1 }] });
    let _ = d.player(0, patch(sneaky));
    assert_eq!(d.campaign.meta().settings.mods, Vec::<ModEntry>::new());
}

#[test]
fn a_proto_key_in_a_settings_patch_is_harmless() {
    let mut d = lobby(alternating(2));
    let mut map = Map::new();
    map.insert("__proto__".into(), json!({ "polluted": true }));
    let _ = d.player(0, Command::EditSettings { patch: map });
    assert!(d.campaign.meta().settings.name != "polluted");
}

#[test]
fn changing_the_galaxy_in_the_lobby_swaps_the_board() {
    let mut d = lobby(alternating(2));
    d.ok(0, patch(json!({ "galaxyId": "duel" })));
    assert_eq!(d.campaign.snapshot().galaxy.id().as_str(), "duel");
    assert_eq!(d.ship_planets(Side::A), vec![Some("alpha-cap".to_owned())]);
}

#[test]
fn changing_starting_credits_in_the_lobby_reseeds_both_treasuries() {
    let mut d = lobby(alternating(2));
    d.ok(0, patch(json!({ "gameplay": { "startingUnits": 2.5 } })));
    assert_eq!((d.credits(Side::A), d.credits(Side::B)), (2500, 2500));
}

#[test]
fn capital_mode_is_refused_on_a_galaxy_without_both_capitals_and_the_reverse_switch_too() {
    let mut d = lobby_with(json!({ "galaxyId": "spec-nocap" }));
    assert!(matches!(
        d.player(0, patch(json!({ "winCondition": "capital" }))),
        Err(Reject::BadSettings(_))
    ));
    let mut d = lobby_with(json!({ "winCondition": "capital" }));
    assert!(matches!(
        d.player(0, patch(json!({ "galaxyId": "spec-nocap" }))),
        Err(Reject::BadSettings(_))
    ));
    assert_eq!(d.campaign.snapshot().galaxy.id().as_str(), "spec-line");
}

#[test]
fn kicking_removes_the_seat_and_a_kicked_commander_never_leaves_the_office_on_a_missing_seat() {
    let mut d = Driver::started(&Options {
        seats: alternating(4),
        ..Options::default()
    });
    let commander = d.commander_seat(Side::B);
    d.ok(
        0,
        Command::Kick {
            player: PlayerId::new(commander),
        },
    );
    assert!(!d.campaign.roster().contains(PlayerId::new(commander)));
    assert!(
        d.commander(Side::B)
            .is_none_or(|id| d.campaign.roster().contains(id))
    );
}

#[test]
fn the_host_moving_the_commander_to_the_other_side_hands_the_office_on() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::B)]);
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(1))),
        },
    );
    d.ok(
        0,
        Command::AssignSide {
            player: PlayerId::new(1),
            side: Some(Side::A),
        },
    );
    assert_eq!(d.commander_seat(Side::B), 2);
}

#[test]
fn the_host_replaces_the_mod_list_in_the_lobby_which_clears_every_sync_report() {
    let mut d = lobby(alternating(2));
    d.ok(
        0,
        Command::SetMods {
            mods: vec![module("A", "1")],
        },
    );
    d.ok(
        1,
        Command::ReportModSync(ModSync {
            synced: 1,
            total: 1,
            status: SyncStatus::Synced,
        }),
    );
    d.ok(
        0,
        Command::SetMods {
            mods: vec![module("A", "1"), module("B", "1")],
        },
    );
    assert!(
        d.campaign
            .roster()
            .get(PlayerId::new(1))
            .unwrap()
            .mod_sync
            .is_none()
    );
}

#[test]
fn mod_lists_reject_duplicates_but_allow_other_versions() {
    let mut d = lobby(alternating(2));
    assert!(matches!(
        d.player(
            0,
            Command::SetMods {
                mods: vec![module("A", "1"), module("A", "1")]
            }
        ),
        Err(Reject::BadMods(_))
    ));
    assert!(
        d.player(
            0,
            Command::SetMods {
                mods: vec![module("A", "1"), module("A", "2")]
            }
        )
        .is_ok()
    );
}

#[test]
fn bad_mod_rows_and_overlong_lists_are_rejected() {
    let mut bad_ids = module("A", "1");
    bad_ids.nexus_mod_id = Some(0);
    let mut half_ids = module("A", "1");
    half_ids.nexus_file_id = None;
    let mut off_nexus = module("A", "1");
    off_nexus.picture_url = Some("https://evil.example/x.png".into());
    let mut cleartext = module("A", "1");
    cleartext.picture_url = Some("http://staticdelivery.nexusmods.com/x.png".into());
    for row in [bad_ids, half_ids, off_nexus, cleartext, module("", "1")] {
        let mut d = lobby(alternating(2));
        assert!(
            matches!(
                d.player(
                    0,
                    Command::SetMods {
                        mods: vec![row.clone()]
                    }
                ),
                Err(Reject::BadMods(_))
            ),
            "{row:?}"
        );
    }
    let mut d = lobby(alternating(2));
    let long: Vec<ModEntry> = (0..513).map(|i| module(&format!("M{i}"), "1")).collect();
    assert!(matches!(
        d.player(0, Command::SetMods { mods: long }),
        Err(Reject::BadMods(_))
    ));
}

#[test]
fn only_singleplayer_takes_a_mod_without_a_nexus_link() {
    let mut linkless = module("Battlefront Plus", "11.1.02a");
    linkless.nexus_mod_id = None;
    linkless.nexus_file_id = None;
    let mut solo = Driver::lobby(&Options {
        singleplayer: true,
        seats: vec![seat(0, Side::A)],
        ..Options::default()
    });
    assert!(solo.player(0, Command::SetMods { mods: vec![linkless.clone()] }).is_ok());
    let mut d = lobby(alternating(2));
    assert!(matches!(
        d.player(0, Command::SetMods { mods: vec![linkless] }),
        Err(Reject::BadMods(_))
    ));
}

#[test]
fn a_mod_row_with_an_unknown_field_does_not_parse() {
    let row = json!({ "name": "A", "version": "1", "nexusModId": 1, "nexusFileId": 2, "link": "https://evil.example" });
    assert!(serde_json::from_value::<ModEntry>(row).is_err());
}

#[test]
fn who_owns_the_mod_list_depends_on_hosting() {
    let mut dedicated = Driver::lobby(&Options {
        mods_editable: false,
        ..Options::default()
    });
    assert_eq!(
        dedicated.player(
            0,
            Command::SetMods {
                mods: vec![module("A", "1")]
            }
        ),
        Err(Reject::ModsLocked)
    );
    assert!(
        dedicated
            .system(Command::SetServerMods {
                mods: vec![module("A", "1")]
            })
            .is_ok()
    );
    let mut local = lobby(alternating(2));
    assert_eq!(
        local.system(Command::SetServerMods {
            mods: vec![module("A", "1")]
        }),
        Err(Reject::ModsLocked)
    );
}

#[test]
fn mod_lists_are_frozen_after_the_lobby() {
    let mut d = Driver::started(&Options::default());
    assert_eq!(
        d.player(
            0,
            Command::SetMods {
                mods: vec![module("A", "1")]
            }
        ),
        Err(Reject::WrongPhase)
    );
}

#[test]
fn inconsistent_mod_sync_reports_are_rejected() {
    let reports = [
        ModSync {
            synced: 2,
            total: 1,
            status: SyncStatus::Downloading,
        },
        ModSync {
            synced: 0,
            total: 3,
            status: SyncStatus::Missing,
        },
        ModSync {
            synced: 0,
            total: 1,
            status: SyncStatus::Synced,
        },
    ];
    for report in reports {
        let mut d = lobby(alternating(2));
        d.ok(
            0,
            Command::SetMods {
                mods: vec![module("A", "1")],
            },
        );
        assert_eq!(
            d.player(1, Command::ReportModSync(report)),
            Err(Reject::BadModSync),
            "{report:?}"
        );
    }
    let mut d = lobby(alternating(2));
    assert_eq!(
        d.player(
            9,
            Command::ReportModSync(ModSync {
                synced: 0,
                total: 0,
                status: SyncStatus::Synced
            })
        ),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn a_seat_records_its_own_trimmed_kyber_identity_and_ids_are_unique() {
    let mut d = lobby(alternating(2));
    d.ok(
        1,
        Command::SetKyberIdentity {
            user_id: " 42 ".into(),
            persona: "  Ada ".into(),
        },
    );
    let kyber = d
        .campaign
        .roster()
        .get(PlayerId::new(1))
        .unwrap()
        .kyber
        .clone()
        .unwrap();
    assert_eq!(
        (kyber.user_id.as_str(), kyber.persona.as_str()),
        ("42", "Ada")
    );
    assert_eq!(
        d.player(
            0,
            Command::SetKyberIdentity {
                user_id: "42".into(),
                persona: "Imp".into()
            }
        ),
        Err(Reject::IdentityTaken)
    );
}

#[test]
fn malformed_kyber_identities_are_rejected() {
    for (user, persona) in [
        ("42", "A\u{7}"),
        ("4 2", "Ada"),
        (&*"x".repeat(65), "Ada"),
        ("42", "   "),
    ] {
        let mut d = lobby(alternating(2));
        let command = Command::SetKyberIdentity {
            user_id: user.to_owned(),
            persona: persona.to_owned(),
        };
        assert_eq!(
            d.player(1, command),
            Err(Reject::BadIdentity),
            "{user:?} {persona:?}"
        );
    }
    let mut d = lobby(alternating(2));
    assert_eq!(
        d.player(
            9,
            Command::SetKyberIdentity {
                user_id: "42".into(),
                persona: "Ada".into()
            }
        ),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn presence_and_health_for_seats_not_in_the_roster_are_refused() {
    let mut d = lobby(alternating(2));
    assert_eq!(
        d.system(Command::Presence {
            player: PlayerId::new(42),
            connected: true
        }),
        Err(Reject::UnknownPlayer)
    );
    assert_eq!(
        d.system(Command::Health {
            player: PlayerId::new(42),
            health: gc_domain::Health::default()
        }),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn after_the_host_ends_the_campaign_only_the_server_may_act() {
    let mut d = Driver::started(&Options::default());
    d.system(Command::EndByHost { name: None }).unwrap();
    assert_eq!(d.player(0, Command::ConfirmTurn), Err(Reject::Ended));
    assert_eq!(
        d.campaign
            .meta()
            .ended
            .as_ref()
            .map(|ended| ended.by.as_str()),
        Some("P0")
    );
}

#[test]
fn reloading_an_ended_campaign_lets_players_act_again() {
    let mut d = Driver::started(&Options::default());
    d.system(Command::EndByHost { name: None }).unwrap();
    d.system(Command::Reload).unwrap();
    assert_eq!(d.campaign.meta().ended, None);
    assert!(d.player(0, Command::ConfirmTurn).is_ok());
}

/// A started campaign with `seats` and the settings over the defaults.
fn started_with(seats: Vec<Seat>, settings: Value) -> Driver {
    Driver::started(&Options { seats, settings, ..Options::default() })
}

/// A host kick or side move aimed at the commander of a side of three connected players.
fn remove_commander_of_three(command: impl FnOnce(PlayerId) -> Command) -> Driver {
    let mut d = started_with(alternating(6), json!({}));
    let commander = d.commander(Side::B).expect("b has a commander");
    d.ok(0, command(commander));
    d
}

/// Kick empties the office before succession runs (review #7).
#[test]
fn kicking_the_commander_of_a_three_player_side_seats_a_successor() {
    let d = remove_commander_of_three(|player| Command::Kick { player });
    let next = d.commander(Side::B).map(PlayerId::get);
    assert!(matches!(next, Some(3 | 5)), "kicked commander left no successor: {next:?}");
}

/// AssignSide empties the office before succession runs (review #7).
#[test]
fn moving_the_commander_off_a_three_player_side_seats_a_successor() {
    let d = remove_commander_of_three(|player| Command::AssignSide { player, side: Some(Side::A) });
    let next = d.commander(Side::B).map(PlayerId::get);
    assert!(matches!(next, Some(3 | 5)), "moved commander left no successor: {next:?}");
}

/// Under player-chooses, SwitchSide is not blocked by the wait it would end; once synced, the wait ends.
#[test]
fn a_late_joiner_who_picks_a_side_fills_the_side_the_campaign_waits_for() {
    let mut d = started_with(alternating(2), json!({ "lateJoin": "player-chooses", "mods": [support::ioi_702()] }));
    d.ok(0, Command::ReportModSync(ModSync { status: SyncStatus::Synced, synced: 1, total: 1 }));
    d.presence(1, false);
    d.ok(5, Command::Join { name: "Late".into() });
    let picked = d.player(5, Command::SwitchSide { side: Side::B });
    assert!(picked.is_ok(), "a late joiner cannot pick the side the campaign waits for: {picked:?}");
    // Still unsynced in the lobby, so the campaign keeps waiting until their mods finish syncing.
    assert_eq!(d.campaign.waiting_for(), vec![Side::B]);
    d.ok(5, Command::ReportModSync(ModSync { status: SyncStatus::Synced, synced: 1, total: 1 }));
    assert_eq!(d.campaign.waiting_for(), Vec::<Side>::new(), "the synced late joiner did not end the wait");
}

/// Starting while a side's only player is still unsynced in the lobby pauses the campaign until they finish syncing.
#[test]
fn starting_with_an_unsynced_side_pauses_until_a_synced_player_enters() {
    let mut d = Driver::lobby(&Options {
        settings: json!({ "mods": [support::ioi_702()] }),
        ..Options::default()
    });
    d.ok(0, Command::ReportModSync(ModSync { status: SyncStatus::Synced, synced: 1, total: 1 }));
    d.ok(1, Command::ReportModSync(ModSync { status: SyncStatus::Downloading, synced: 0, total: 1 }));
    d.ok(0, Command::Start { commanders: PerSide::default() });
    assert_eq!(d.campaign.waiting_for(), vec![Side::B]);
    d.ok(1, Command::ReportModSync(ModSync { status: SyncStatus::Synced, synced: 1, total: 1 }));
    assert_eq!(d.campaign.waiting_for(), Vec::<Side>::new());
}

/// Late joins sent as gc-server does (Join, then Presence false) still balance.
#[test]
fn a_burst_of_late_joiners_alternates_sides_within_the_side_cap() {
    let mut d = started_with(alternating(2), json!({ "maxPlayers": 6 }));
    for id in 2..=5 {
        d.join_offline(id).unwrap();
    }
    for id in 2..=5 {
        let _ = d.system(Command::Presence { player: PlayerId::new(id), connected: true });
    }
    let sides: Vec<Option<Side>> = (2..=5).map(|id| d.side_of(id)).collect();
    let expected = [Side::A, Side::B, Side::A, Side::B].map(Some);
    assert_eq!(sides, expected, "late joiners in a burst all land on one side");
    for side in Side::BOTH {
        assert!(d.active(side).len() <= 3, "side {side} passed half of max players: {:?}", d.active(side));
    }
}

/// An offline seat cannot reconnect onto a side already at half of max players.
#[test]
fn a_reconnect_to_a_full_side_is_refused_until_there_is_room() {
    let seats = vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::A)];
    let mut d = started_with(seats, json!({ "maxPlayers": 4 }));
    d.presence(2, false);
    d.join_offline(5).unwrap();
    d.presence(5, true);
    assert_eq!(d.active(Side::A), vec![0, 5], "arrange: the late joiner fills a's free slot");
    let _ = d.system(Command::Presence { player: PlayerId::new(2), connected: true });
    assert!(d.active(Side::A).len() <= 2, "a reconnect pushed side a past half: {:?}", d.active(Side::A));
    assert!(!d.active(Side::A).contains(&2), "a reconnect to a full side counts as active");
}

/// Before the start an offline seat keeps its side but not a slot in it.
#[test]
fn an_offline_lobby_seat_does_not_count_toward_its_sides_cap() {
    let mut d = Driver::lobby(&Options { settings: json!({ "maxPlayers": 4 }), seats: alternating(4), ..Options::default() });
    d.presence(2, false);
    assert_eq!(d.join_offline(5), Ok(()), "an offline lobby seat fills its side");
    assert_eq!(d.side_of(5), Some(Side::A), "the join did not take the offline seat's side");
}

/// Leave after the start keeps the seat; a reconnect reopens it.
#[test]
fn leaving_after_the_start_keeps_the_seat_and_its_side_until_it_rejoins() {
    let mut d = started_with(alternating(4), json!({}));
    d.ok(3, Command::Leave);
    assert_eq!(d.side_of(3), Some(Side::B), "leaving after the start deleted the seat");
    let _ = d.system(Command::Presence { player: PlayerId::new(3), connected: true });
    assert!(d.active(Side::B).contains(&3), "a rejoin did not reopen the kept seat");
}

/// Expanded maps and the shop toggle cannot change once the campaign runs.
#[test]
fn expanded_maps_and_the_shop_are_locked_after_the_start() {
    for value in [json!({ "expandedMaps": true }), json!({ "shopEnabled": false })] {
        let mut d = Driver::started(&Options::default());
        let before = d.campaign.clone();
        assert!(d.player(0, patch(value.clone())).is_err(), "{value} changed after the start");
        assert_eq!(d.campaign, before, "{value}");
    }
}

/// Max players, battle size, and late join stay editable after the start.
#[test]
fn hosting_size_and_late_join_settings_still_apply_after_the_start() {
    let mut d = Driver::started(&Options::default());
    d.ok(0, patch(json!({ "maxPlayers": 20, "battleSize": "custom", "lateJoin": "player-chooses" })));
    let settings = &d.campaign.meta().settings;
    assert_eq!(
        (settings.max_players, settings.battle_size, settings.late_join),
        (20, gc_domain::BattleSize::Custom, gc_domain::LateJoin::PlayerChooses)
    );
}

/// Max players outside the even 2 to 64 range is refused.
#[test]
fn max_players_is_an_even_number_from_2_to_64() {
    for players in [2, 64] {
        let mut d = lobby(alternating(2));
        assert!(d.player(0, patch(json!({ "maxPlayers": players }))).is_ok(), "{players} is refused");
    }
    for players in [0, 1, 3, 63, 65, 66, 70, 80] {
        let mut d = lobby(alternating(2));
        assert!(
            matches!(d.player(0, patch(json!({ "maxPlayers": players }))), Err(Reject::BadSettings(_))),
            "{players} players is accepted"
        );
    }
}

/// Start picks a connected member, not an offline first seat.
#[test]
fn the_start_never_seats_an_offline_commander() {
    let mut d = lobby(vec![seat(0, Side::A), seat(1, Side::B), seat(3, Side::B)]);
    d.presence(1, false);
    d.ok(0, Command::Start { commanders: PerSide::default() });
    assert_eq!(d.commander(Side::B), Some(PlayerId::new(3)), "the start seated an offline commander");
}