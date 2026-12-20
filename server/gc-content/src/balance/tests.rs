//! Balance defaults, credit rounding, price precedence, payouts, pack sizes, and patch merging.

use serde_json::json;

use super::*;

/// The shipped balance patched with `patch`.
fn with(patch: &serde_json::Value) -> Balance {
    Balance::shipped().patched(patch).unwrap()
}

#[test]
fn shipped_balance_is_valid() {
    let balance = Balance::shipped();
    assert_eq!(balance.scale, 1000.0);
    assert_eq!(balance.rounding, Rounding { step: Step::Magnitude, mode: RoundingMode::Up });
}

#[test]
fn rounds_units_with_a_fixed_step_and_floor() {
    let up = with(&json!({ "rounding": { "step": 1, "mode": "up" } }));
    assert_eq!(up.credits(0.25), 250);
    assert_eq!(up.credits(1.2), 1200);
    assert_eq!(up.credits(0.2 * 0.2), 40);
    assert_eq!(up.credits(0.0), 0);
    assert_eq!(with(&json!({ "rounding": { "step": 50, "mode": "up" } })).credits(0.21), 250);
    let down = with(&json!({ "rounding": { "step": 50, "mode": "down" } }));
    assert_eq!(down.credits(0.21), 200);
    assert_eq!(down.credits(0.001), 50, "a positive amount stays at least one step");
}

#[test]
fn magnitude_step_rounds_one_order_below_each_amount() {
    let up = Balance::shipped();
    for (credits, expected) in [(1249.2, 1300), (1200.0, 1200), (287.5, 290), (12345.0, 13000), (46.2, 47), (996.0, 1000)] {
        assert_eq!(up.round_credits(credits), expected, "{credits}");
    }
    let nearest = with(&json!({ "rounding": { "mode": "nearest" } }));
    assert_eq!(nearest.round_credits(1249.2), 1200);
    assert_eq!(nearest.round_credits(1250.0), 1300);
    assert_eq!(with(&json!({ "rounding": { "mode": "down" } })).round_credits(1299.0), 1200);
}

#[test]
fn item_costs_prefer_faction_qualified_then_id_then_category() {
    let balance = Balance::shipped();
    let units = |faction: &str, item: &str, category| balance.prices_for(faction, None).item_units(item, category);
    assert_eq!(units("galactic-republic", "republic-clone-commando", ItemCategory::Reinforcements), 1.0);
    assert_eq!(units("rebel-alliance", "rebel-ewok-hunter", ItemCategory::Reinforcements), 0.45);
    assert_eq!(units("user-faction", "mystery", ItemCategory::Heroes), 2.5);
}

#[test]
fn battlefront_plus_prices_replace_flat_item_costs_only_in_campaigns_running_it() {
    let balance = Balance::shipped();
    let bf_plus = [RequiredMod::BattlefrontPlus];
    let stock = balance.prices_for("galactic-empire", None);
    let modded = stock.with_mods(&bf_plus);
    let trooper = ItemCategory::Reinforcements;
    assert_eq!(stock.item_units("empire-death-trooper", trooper), 1.0);
    assert_eq!(modded.item_units("empire-death-trooper", trooper), 1.0, "2,000 BP at 2,000 BP per unit");
    assert_eq!(modded.unlock_units("empire-death-trooper", trooper), 6.0);
    assert_eq!(modded.item_units("rebel-ewok-hunter", trooper), 0.375);
    assert_eq!(modded.item_units("vader", ItemCategory::Heroes), 4.5, "items the mod does not price keep the flat cost");
    let host = with(&json!({ "factionDefaults": { "galactic-empire": { "itemCosts": { "empire-death-trooper": 2.0 } } } }));
    assert_eq!(host.prices_for("galactic-empire", None).with_mods(&bf_plus).item_units("empire-death-trooper", trooper), 2.0);
}

#[test]
fn mod_costs_patch_merges_and_files_without_them_get_the_shipped_tables() {
    let patched = with(&json!({ "modCosts": { "battlefront-plus": { "itemCosts": { "empire-death-trooper": 0.9, "empire-isb-agent": null } } } }));
    let costs = &patched.mod_costs[&RequiredMod::BattlefrontPlus];
    assert_eq!(costs.item_costs.get("empire-death-trooper"), Some(&0.9));
    assert!(!costs.item_costs.contains_key("empire-isb-agent"));
    assert!(costs.item_costs.contains_key("empire-rocket-trooper"), "other mod prices are kept");
    let mut file = serde_json::to_value(Balance::shipped()).unwrap();
    file.as_object_mut().unwrap().remove("modCosts");
    let old: Balance = serde_json::from_value(file).unwrap();
    assert_eq!(old.mod_costs, Balance::shipped().mod_costs);
}

#[test]
fn matchup_override_beats_flat_matchup_key_which_beats_faction_default() {
    let balance = with(&json!({
        "factionDefaults": { "rebels": { "itemCosts": { "luke": 0.5 } } },
        "itemCosts": { "rebels@empire/luke": 0.7 },
        "matchupOverrides": { "rebels@empire": { "itemCosts": { "luke": 0.9 } } }
    }));
    assert_eq!(balance.prices_for("rebels", Some("empire")).item_units("luke", ItemCategory::Heroes), 0.9);
    assert_eq!(balance.prices_for("rebels", Some("cis")).item_units("luke", ItemCategory::Heroes), 0.5);
    let without_matchup = with(&json!({
        "factionDefaults": { "rebels": { "itemCosts": { "luke": 0.5 } } },
        "itemCosts": { "rebels@empire/luke": 0.7 }
    }));
    assert_eq!(without_matchup.prices_for("rebels", Some("empire")).item_units("luke", ItemCategory::Heroes), 0.7);
}

#[test]
fn unlock_costs_layer_like_stock_costs_over_the_shipped_unlock_table() {
    let balance = Balance::shipped();
    let prices = balance.prices_for("galactic-empire", None);
    assert_eq!(prices.unlock_units("empire-death-trooper", ItemCategory::Reinforcements), 6.0);
    assert_eq!(prices.unlock_units("mystery", ItemCategory::Heroes), 6.0);
    let patched = with(&json!({
        "unlockCosts": { "rebels@empire/luke": 7.0 },
        "factionDefaults": { "rebels": { "unlockCosts": { "luke": 3.0 }, "unlockCategoryDefaults": { "hero": 4.0 } } }
    }));
    assert_eq!(patched.prices_for("rebels", Some("empire")).unlock_units("luke", ItemCategory::Heroes), 7.0);
    assert_eq!(patched.prices_for("rebels", Some("cis")).unlock_units("luke", ItemCategory::Heroes), 3.0);
    assert_eq!(patched.prices_for("rebels", None).unlock_units("leia", ItemCategory::Heroes), 4.0);
    assert_eq!(patched.prices_for("rebels", None).item_units("luke", ItemCategory::Heroes), 3.5, "stock prices are untouched");
}

#[test]
fn a_purchase_uses_the_unlock_cost_only_in_unlock_mode() {
    let stock = Balance::shipped().prices_for("rebel-alliance", None).purchase_credits("luke", ItemCategory::Heroes);
    assert_eq!(stock, 3500);
    let unlock = with(&json!({ "modes": { "hero": "unlock" } }));
    let prices = unlock.prices_for("rebel-alliance", None);
    assert_eq!(prices.purchase_credits("luke", ItemCategory::Heroes), 7000);
    assert_eq!(prices.purchase_credits("rebel-rocket-trooper", ItemCategory::Reinforcements), 650, "reinforcements stay in count mode");
}

#[test]
fn the_price_multiplier_scales_shop_upgrade_and_ship_prices_but_not_payouts() {
    let doubled = with(&json!({ "priceMultiplier": 2 }));
    let prices = doubled.prices_for("galactic-empire", None);
    assert_eq!(prices.purchase_credits("empire-death-trooper", ItemCategory::Reinforcements), 2000);
    assert_eq!(prices.rung_credits("gun-tier", 1), Some(1600));
    assert_eq!(prices.ship_credits(), 6000);
    assert_eq!(prices.win_reward_units(), 1.0);
    assert!(Balance::shipped().patched(&json!({ "priceMultiplier": 0 })).is_err());
}

#[test]
fn negative_unlock_costs_are_rejected() {
    assert!(Balance::shipped().patched(&json!({ "unlockCosts": { "luke": -1 } })).is_err());
    assert!(Balance::shipped().patched(&json!({ "factionDefaults": { "x": { "unlockCategoryDefaults": { "hero": -1 } } } })).is_err());
}

#[test]
fn reproduces_the_shipped_credit_numbers() {
    let balance = Balance::shipped();
    let prices = balance.prices_for("galactic-empire", None);
    assert_eq!(prices.ship_credits(), 3000);
    assert_eq!(prices.starting_credits(), 0);
    assert_eq!(prices.rung_credits("gun-tier", 1), Some(800));
    assert_eq!(prices.rung_credits("gun-attachments", 1), Some(500));
    assert_eq!(prices.rung_credits("star-level", 1), Some(700));
    assert_eq!(prices.rung_credits("star-unlocks", 4), Some(1500));
    assert_eq!(prices.purchase_credits("vader", ItemCategory::Heroes), 4500);
    assert_eq!(prices.unlock_units("vader", ItemCategory::Heroes), 8.0);
    assert_eq!(prices.rung_credits("mystery", 0), None);
    assert_eq!(prices.rung_credits("gun-tier", 9), None);
}

#[test]
fn payout_applies_multipliers_then_bonuses_before_rounding() {
    let balance = Balance::shipped();
    let winner = balance.prices_for("rebels", Some("empire"));
    let loser = balance.prices_for("empire", Some("rebels"));
    let input = PayoutInput { win_multiplier: 1.2, loss_multiplier: 2.0, winner_bonus_percent: 25.0, loser_bonus_percent: 0.0 };
    let payout = Payout::compute(&winner, &loser, input);
    assert_eq!(payout, Payout { win: 1200, loss: 800, winner: 1500, loser: 800, held: 1100 });
}

#[test]
fn conquer_credits_are_the_conquer_percent_of_the_win_reward_with_faction_layers() {
    let balance = Balance::shipped();
    assert_eq!(balance.conquer_percent, 50.0);
    assert_eq!(balance.prices_for("rebels", Some("empire")).conquer_credits(), 500);
    let quarter = with(&json!({ "conquerPercent": 25 }));
    assert_eq!(quarter.prices_for("rebels", Some("empire")).conquer_credits(), 250);
    assert_eq!(with(&json!({ "conquerPercent": 0 })).prices_for("rebels", Some("empire")).conquer_credits(), 0);
    let layered = with(&json!({ "conquerPercent": 50, "factionDefaults": { "rebels": { "winReward": 2 } } }));
    assert_eq!(layered.prices_for("rebels", Some("empire")).conquer_credits(), 1000);
    assert_eq!(layered.prices_for("empire", Some("rebels")).conquer_credits(), 500);
}

#[test]
fn pack_sizes_follow_base_plus_per_player_but_never_heroes() {
    let balance = Balance::shipped();
    assert_eq!(balance.pack_size("reinforcements", 1), 8);
    assert_eq!(balance.pack_size("reinforcements", 6), 10);
    assert_eq!(balance.pack_size("reinforcements", 13), 13);
    assert_eq!(balance.pack_size("reinforcements", 25), 18);
    assert_eq!(balance.pack_size("vehicles", 1), 2);
    assert_eq!(balance.pack_size("vehicles", 21), 5);
    assert_eq!(balance.pack_size("heroes", 25), 1);
    assert_eq!(balance.pack_size("upgrades", 25), 1);
}

#[test]
fn pack_formulas_round_to_nearest_and_stay_between_one_and_the_cap() {
    let balance = with(&json!({ "packScaling": {
        "reinforcements": { "base": 0, "perPlayer": 0 },
        "vehicles": { "base": 60, "perPlayer": 16 }
    } }));
    assert_eq!(balance.pack_size("reinforcements", 10), 1, "a zero formula still adds one spawn");
    assert_eq!(balance.pack_size("vehicles", 32), 64, "a huge formula stops at the cap");
    let half = with(&json!({ "packScaling": { "reinforcements": { "base": 2, "perPlayer": 0.5 } } }));
    assert_eq!(half.pack_size("reinforcements", 1), 3, "2.5 rounds up");
    assert_eq!(half.pack_size("reinforcements", 3), 4, "3.5 rounds up");
}

#[test]
fn a_pack_patch_merges_one_field_and_drops_the_old_tier_list() {
    let balance = with(&json!({ "packScaling": { "reinforcements": { "base": 6 }, "tiers": [{ "minPlayersPerSide": 1 }] } }));
    assert_eq!(balance.pack_scaling.reinforcements.base, 6.0);
    assert_eq!(balance.pack_scaling.reinforcements.per_player, 0.4, "an untouched field keeps its value");
    assert_eq!(balance.pack_scaling.vehicles.base, 2.0);
    assert!(Balance::shipped().patched(&json!({ "packScaling": { "vehicles": { "perPlayer": 17 } } })).is_err());
}

#[test]
fn unlock_mode_categories_get_one_spawn() {
    let balance = with(&json!({ "modes": { "vehicle": "unlock" } }));
    assert_eq!(balance.pack_size("vehicles", 20), 1);
    assert_eq!(balance.pack_size("reinforcements", 20), 16);
}

#[test]
fn patch_merges_nested_objects_and_null_deletes_item_costs() {
    let balance = with(&json!({ "elections": { "ballotSeconds": 45 }, "itemCosts": { "vader": null, "new-item": 0.3 } }));
    assert_eq!(balance.elections.ballot_seconds, 45);
    assert_eq!(balance.elections.quorum_percent, 40, "untouched election fields keep their values");
    assert!(!balance.item_costs.contains_key("vader"));
    assert_eq!(balance.item_costs.get("new-item"), Some(&0.3));
    assert!(balance.item_costs.contains_key("boba"), "other item costs are kept");
}

#[test]
fn patch_with_every_root_key_replaces_the_balance() {
    let mut full = serde_json::to_value(Balance::default()).unwrap();
    full["itemCosts"] = json!({});
    let replaced = Balance::shipped().patched(&full).unwrap();
    assert!(replaced.item_costs.is_empty());
}

#[test]
fn override_patch_null_removes_an_entry_and_merges_fields() {
    let base = with(&json!({ "factionDefaults": { "rebels": { "winReward": 2, "itemCosts": { "luke": 1 } } } }));
    let merged = base.patched(&json!({ "factionDefaults": { "rebels": { "itemCosts": { "leia": 2 } } } })).unwrap();
    let rebels = &merged.faction_defaults["rebels"];
    assert_eq!(rebels.win_reward, Some(2.0));
    assert_eq!(rebels.item_costs.as_ref().unwrap().len(), 2);
    let removed = merged.patched(&json!({ "factionDefaults": { "rebels": null } })).unwrap();
    assert!(removed.faction_defaults.is_empty());
}

#[test]
fn loadout_patch_merges_counts_and_replaces_unlocked() {
    let balance = with(&json!({ "loadout": { "a": { "counts": { "luke": 1 }, "unlocked": ["x", 3], "gunTier": 2 } } }));
    let side_a = balance.loadout_of(Side::A);
    assert_eq!(side_a.counts.get("luke"), Some(&1));
    assert_eq!(side_a.unlocked, vec!["x".to_owned()]);
    assert_eq!(side_a.gun_tier, 2);
    assert_eq!(balance.loadout_of(Side::B), Balance::shipped().loadout_of(Side::B));
}

#[test]
fn patch_out_of_range_values_are_rejected() {
    for patch in [
        json!({ "maxShips": 0 }),
        json!({ "turnSeconds": 4000 }),
        json!({ "conquerPercent": 101 }),
        json!({ "conquerPercent": -1 }),
        json!({ "elections": { "quorumPercent": 101 } }),
    ] {
        assert!(Balance::shipped().patched(&patch).is_err(), "{patch}");
    }
}

#[test]
fn null_settings_value_is_the_shipped_balance() {
    assert_eq!(Balance::from_settings(None).unwrap(), Balance::shipped());
}

#[test]
fn rounding_step_accepts_magnitude_and_numbers_only() {
    assert!(Balance::shipped().patched(&json!({ "rounding": { "step": "ten" } })).is_err());
    assert_eq!(with(&json!({ "rounding": { "step": 10 } })).rounding.step, Step::Fixed(10));
}
