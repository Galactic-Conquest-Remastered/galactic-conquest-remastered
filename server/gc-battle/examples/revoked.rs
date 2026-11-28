//! Prints the Battlefront unlock bits a side loses at the given tiers, as a JSON array, for the local dev battle script.
//!
//! Usage: `cargo run -q -p gc-battle --example revoked -- <gun> <attachment> <card-rank> <shop-ranks>`
//! where `<shop-ranks>` is the star-unlock rung ranks, comma separated (for example `0,2,5,10,15,20,25`).

use std::path::PathBuf;
use std::process::ExitCode;
use std::{env, fs};

use gc_battle::{Progression, revoked};
use gc_content::{parse_unlock_tiers, parse_weapon_tiers};

/// Parses one numeric argument, naming it in the error.
fn number(args: &[String], index: usize, name: &str) -> Result<u32, String> {
    args.get(index).ok_or_else(|| format!("missing <{name}>"))?.parse().map_err(|error| format!("<{name}> must be a whole number ({error})"))
}

/// Runs the example; the error is the message to print.
fn run(args: &[String]) -> Result<String, String> {
    let progression = Progression {
        gun_tier: number(args, 0, "gun")?,
        attachment_tier: number(args, 1, "attachment")?,
        card_rank: number(args, 2, "card-rank")?,
    };
    let ranks = args
        .get(3)
        .ok_or("missing <shop-ranks>")?
        .split(',')
        .map(|rank| rank.trim().parse::<u32>().map_err(|error| format!("shop rank `{rank}` must be a whole number ({error})")))
        .collect::<Result<Vec<_>, _>>()?;
    let factions = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content/factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).map_err(|error| format!("reading {name}: {error}"));
    let weapons = parse_weapon_tiers(&read("weapon-tiers.json")?).map_err(|issues| format!("weapon-tiers.json: {issues:?}"))?;
    let tiers = parse_unlock_tiers(&read("unlock-tiers.json")?).map_err(|issues| format!("unlock-tiers.json: {issues:?}"))?;
    serde_json::to_string(&revoked(progression, &ranks, &weapons, &tiers)).map_err(|error| error.to_string())
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match run(&args) {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("revoked: {message}");
            ExitCode::FAILURE
        }
    }
}
