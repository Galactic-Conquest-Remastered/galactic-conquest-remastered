//! Per-category budgets. The troops save from income: each turn they add [`TROOP_SHARE`] of what the side earned to
//! their savings, up to [`RESERVE_PACKS`] of their dearest pack, while their stock is under its cap, and a heavy loss (a battle that leaves
//! the stock under half a pack) sets the savings back to zero, so a drained side rebuilds over a turn or two of income
//! rather than at once, sooner the richer it is, while a small dip rebuilds from the savings and the reserve can grow
//! (user, 2026-12-13). The savings are worked out from the side's turn ledger. Every
//! other category owns a share of all the money not spent on troops and not in their savings (lifetime shop spending
//! plus treasury), less what it has spent, so the savings a heavy loss clears go back to the others. No category holds more
//! than its dearest row costs: what lies past that goes to the categories still under theirs, and once every category
//! is full the rest is free for any category, the troops only once their stock covers a battle. A category with
//! nothing left to buy, or whose stock is full, gives its share to the rest. From the second short planning phase
//! ([`BOOST_FROM`]) the troops save [`BOOSTED_TROOP_SHARE`] and may spend the free credits and [`EARLY_REACH`] of the
//! other categories' balances, and from the third ([`LONG_WINDOW`]) all of them, so a rich side rebuilds a turn sooner
//! than a poor one and no rebuild waits long (user, 2026-12-13: windows last a turn, at most two).

use std::collections::BTreeMap;

use gc_content::Slug;
use gc_domain::{ShopItemView, ShopView, TurnClose, TurnRecord};

use crate::allowance::RESERVE_PACKS;

/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";
/// A heavy loss leaves the stock under one pack divided by this.
const HEAVY_LOSS_DIVISOR: u32 = 2;
/// Share of each turn's earnings the troops save, short of a battle or not (user, 2026-12-13: 65%, no more while short).
const TROOP_SHARE: f64 = 0.65;
/// Planning phases the troops stay short of a battle before their boost starts.
const BOOST_FROM: u32 = 1;
/// Planning phases the troops stay short of a battle before they may spend every other category's balance.
const LONG_WINDOW: u32 = 2;
/// Share of the other categories' balances the boosted troops may spend before their window is long.
const EARLY_REACH: f64 = 0.5;
/// Share of each turn's earnings the boosted troops save.
const BOOSTED_TROOP_SHARE: f64 = 0.825;
/// Shares of the other categories in the money not spent on or saved for troops (user, 2026-12-13: 14 : 10.5 : 10.5).
const OTHER_SHARES: [(&str, f64); 3] = [("upgrades", 0.14), ("vehicles", 0.105), ("heroes", 0.105)];

/// A side's reinforcement stock as the troop budget reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TroopStock {
    /// Spawns in stock now.
    pub(crate) now: u32,
    /// Spawns that cover one battle: below it the troops are short.
    pub(crate) floor: u32,
    /// Spawns past which the troops save nothing more.
    pub(crate) cap: u32,
}

/// A run of planning phases the troop stock has been short of a battle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Shortage {
    /// Planning phases it has lasted before this one.
    pub(crate) turns: u32,
    /// A number fixed for the whole run, for a choice that should hold while it lasts (which trooper to save for).
    pub(crate) seed: u64,
}

impl Shortage {
    /// True once the run has gone on past [`BOOST_FROM`] phases: the troops save more and may spend the free credits.
    pub(crate) fn boosted(self) -> bool {
        self.turns >= BOOST_FROM
    }

    /// Share of the other categories' balances the troops may spend: none before the boost, [`EARLY_REACH`] until the
    /// window is long, then all.
    pub(crate) fn reach(self) -> f64 {
        if self.turns >= LONG_WINDOW {
            1.0
        } else if self.boosted() {
            EARLY_REACH
        } else {
            0.0
        }
    }
}

/// The troops' savings and the shortage they are in, if any.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TroopFund {
    /// Credits saved.
    savings: u64,
    /// The run of short phases this one belongs to.
    shortage: Option<Shortage>,
}

/// What each shop category may still spend this turn.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Budgets {
    /// Credits each budgeted category may spend; a category not named is not budgeted.
    balances: BTreeMap<String, u64>,
    /// Credits past every other category's dearest row, which any category may spend (troops only when not short,
    /// or once boosted).
    free: u64,
    /// The troops' shortage this turn, if their stock is short of a battle.
    shortage: Option<Shortage>,
    /// Credits of the other categories' balances the short troops may still spend this turn.
    raid: u64,
}

impl Budgets {
    /// The budgets of a side whose shop is `shop`, which has spent `spent` on each row, holds `treasury`, keeps
    /// `ledger` and holds `troops`. Only the categories that still want money (`live`) get any, each other category
    /// holding at most its `dearest` row's price.
    pub(crate) fn new(
        shop: &ShopView,
        spent: &BTreeMap<Slug, u64>,
        treasury: u64,
        ledger: &[TurnRecord],
        troops: TroopStock,
        live: &[&str],
        dearest: &BTreeMap<&str, u64>,
    ) -> Self {
        let mut spent_by: BTreeMap<&str, u64> = BTreeMap::new();
        for item in &shop.items {
            let (id, category) = match item {
                ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id, category),
            };
            *spent_by.entry(category.as_str()).or_default() += spent.get(id).copied().unwrap_or(0);
        }
        let wealth = spent_by.values().sum::<u64>() + treasury;
        let troops_spent = spent_by.get(REINFORCEMENTS).copied().unwrap_or(0);
        let fund = fund(ledger, troops, wealth, dearest.get(REINFORCEMENTS).copied().unwrap_or(0));
        let troop_balance = if live.contains(&REINFORCEMENTS) { fund.savings.min(treasury) } else { 0 };
        let pool = credits(wealth.saturating_sub(troops_spent).saturating_sub(troop_balance));
        let shares = shares(live);
        let cap = |category: &str| credits(dearest.get(category).copied().unwrap_or(0));
        let mut raw: BTreeMap<&str, f64> =
            shares.iter().map(|(category, share)| (*category, (share * pool - credits(spent_by.get(category).copied().unwrap_or(0))).max(0.0))).collect();
        let mut free = 0.0;
        for _ in 0..shares.len() {
            let spill: f64 = raw.iter_mut().map(|(category, balance)| { let over = (*balance - cap(category)).max(0.0); *balance -= over; over }).sum();
            let room: Vec<(&str, f64)> = shares.iter().filter(|(category, _)| raw[category] < cap(category)).copied().collect();
            let room_share: f64 = room.iter().map(|(_, share)| share).sum();
            if spill <= 0.0 {
                break;
            }
            if room_share <= 0.0 {
                free += spill;
                break;
            }
            for (category, share) in room {
                *raw.get_mut(category).expect("every shared category has a balance") += spill * share / room_share;
            }
        }
        free += raw.iter().map(|(category, balance)| (*balance - cap(category)).max(0.0)).sum::<f64>();
        let rest = credits(treasury - troop_balance);
        let owed: f64 = raw.iter().map(|(category, balance)| balance.min(cap(category))).sum::<f64>() + free;
        let scale = if owed > rest { rest / owed } else { 1.0 };
        let mut balances: BTreeMap<String, u64> = raw.iter().map(|(category, balance)| ((*category).to_owned(), whole(balance.min(cap(category)) * scale))).collect();
        let raid = whole(fund.shortage.map_or(0.0, Shortage::reach) * credits(balances.values().sum()));
        balances.insert(REINFORCEMENTS.to_owned(), troop_balance);
        Budgets { balances, free: whole(free * scale), shortage: fund.shortage, raid }
    }

    /// The troops' shortage this turn, if their stock is short of a battle.
    pub(crate) fn shortage(&self) -> Option<Shortage> {
        self.shortage
    }

    /// True when a row of `category` at `price` fits its category's balance plus the free credits, which troops may
    /// use only while `troops_short` is false or they are boosted; boosted short troops may also spend what is left of
    /// their reach into the other categories' balances. An unbudgeted category always fits.
    pub(crate) fn allows(&self, category: &str, price: u64, troops_short: bool) -> bool {
        let Some(balance) = self.balances.get(category) else { return true };
        if category != REINFORCEMENTS || !troops_short {
            return price <= balance + self.free;
        }
        if self.boosted() { price <= balance + self.free + self.raidable() } else { price <= *balance }
    }

    /// True while the troops are short and boosted.
    fn boosted(&self) -> bool {
        self.shortage.is_some_and(Shortage::boosted)
    }

    /// Credits of the other categories' balances the troops may still take.
    fn raidable(&self) -> u64 {
        let others: u64 = self.balances.iter().filter(|(category, _)| category.as_str() != REINFORCEMENTS).map(|(_, balance)| balance).sum();
        self.raid.min(others)
    }

    /// Records a buy of a row of `category` at `price`: from its balance first, then the free credits, then (boosted
    /// troops) the other categories' balances in turn, within their reach.
    pub(crate) fn spend(&mut self, category: &str, price: u64) {
        let Some(balance) = self.balances.get_mut(category) else { return };
        let own = price.min(*balance);
        *balance -= own;
        let mut owed = price - own;
        let from_free = owed.min(self.free);
        self.free -= from_free;
        owed -= from_free;
        if category == REINFORCEMENTS && self.boosted() {
            let mut reach = owed.min(self.raid);
            self.raid -= reach;
            for (_, other) in self.balances.iter_mut().filter(|(other, _)| other.as_str() != REINFORCEMENTS) {
                let taken = reach.min(*other);
                *other -= taken;
                reach -= taken;
            }
        }
    }

    /// Credits the categories keep for later turns, the troops' savings included: a ship may spend only the free
    /// credits and unbudgeted money.
    pub(crate) fn kept(&self) -> u64 {
        self.balances.values().sum()
    }
}

/// The troops' savings and shortage now, from the side's `ledger`, its `troops` and its `wealth` (treasury plus
/// lifetime shop spending). The savings start at `pack` (the dearest pack) at the oldest entry and hold at most
/// [`RESERVE_PACKS`] of it, so what one turn earns past a pack stays with the troops;
/// between two closed planning phases they drop to zero when the first closed covering a battle and the second opened
/// under half of one (a heavy loss), then gain [`TROOP_SHARE`] of what was earned in between ([`BOOSTED_TROOP_SHARE`] once
/// boosted) if the stock was under its cap, and lose what the second spent on troops. This turn gains its share of
/// what was earned since the last closed phase. A shortage runs from the first phase that opened short until one
/// closes covering a battle.
fn fund(ledger: &[TurnRecord], troops: TroopStock, wealth: u64, pack: u64) -> TroopFund {
    let most = credits(pack) * f64::from(RESERVE_PACKS);
    let mut walk = Walk { bank: credits(pack), most, last: None, since: None, troops };
    for record in ledger {
        let Some(close) = record.closed else { continue };
        walk.open(record.turn, record.troops_before, close.wealth.get());
        if let Some(before) = walk.last {
            walk.bank = (walk.bank - credits(close.troops_spent.get().saturating_sub(before.troops_spent.get()))).max(0.0);
        }
        if close.troops >= troops.floor {
            walk.since = None;
        }
        walk.last = Some(close);
    }
    let turn = ledger.iter().rev().find(|record| record.closed.is_none()).map_or_else(|| ledger.last().map_or(1, |record| record.turn + 1), |record| record.turn);
    walk.open(turn, troops.now, wealth);
    let shortage = walk.since.filter(|_| troops.now < troops.floor).map(|(start, seed)| Shortage { turns: turn.saturating_sub(start), seed });
    TroopFund { savings: whole(walk.bank), shortage }
}

/// The troop savings worked out phase by phase.
struct Walk {
    /// Credits saved.
    bank: f64,
    /// Most the troops may save.
    most: f64,
    /// The last closed phase.
    last: Option<TurnClose>,
    /// The turn the current shortage began and its seed.
    since: Option<(u32, u64)>,
    /// The side's troop floor and cap.
    troops: TroopStock,
}

impl Walk {
    /// Steps to the phase of `turn`, which opened with `opened` spawns, at `wealth`: a battle that left the stock
    /// short of one starts a shortage, and clears the savings if it left under half of one; then the troops save their share of the earnings since
    /// the last closed phase while under the cap.
    fn open(&mut self, turn: u32, opened: u32, wealth: u64) {
        if opened < self.troops.floor {
            if opened * HEAVY_LOSS_DIVISOR < self.troops.floor && self.last.is_some_and(|before| before.troops >= self.troops.floor) {
                self.bank = 0.0;
            }
            if self.since.is_none() {
                self.since = Some((turn, u64::from(turn).wrapping_mul(7_919).wrapping_add(self.last.map_or(0, |before| before.wealth.get()))));
            }
        }
        let Some(before) = self.last else { return };
        let boosted = self.since.is_some_and(|(start, _)| turn.saturating_sub(start) >= BOOST_FROM);
        let share = if boosted { BOOSTED_TROOP_SHARE } else { TROOP_SHARE };
        if opened < self.troops.cap {
            self.bank = (self.bank + share * credits(wealth.saturating_sub(before.wealth.get()))).min(self.most);
        }
    }
}

/// Each live category's share of the money not spent on or saved for troops, scaled up so the live shares sum to 1.
fn shares<'a>(live: &[&str]) -> Vec<(&'a str, f64)> {
    let shares: Vec<(&str, f64)> = OTHER_SHARES.iter().filter(|(category, _)| live.contains(category)).copied().collect();
    let total: f64 = shares.iter().map(|(_, share)| share).sum();
    shares.into_iter().map(|(category, share)| (category, if total > 0.0 { share / total } else { 0.0 })).collect()
}

/// Credits as a float for share arithmetic.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
fn credits(amount: u64) -> f64 {
    amount as f64
}

/// A non-negative credit amount rounded down to whole credits.
#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a non-negative credit amount far below 2^52")]
fn whole(amount: f64) -> u64 {
    amount.max(0.0) as u64
}

#[cfg(test)]
mod tests {
    use gc_domain::Credits;

    use super::*;

    /// All four categories have something to buy.
    const ALL: [&str; 4] = [REINFORCEMENTS, "upgrades", "vehicles", "heroes"];
    /// One pack covers a battle; the stock is full at three.
    const STOCK: TroopStock = TroopStock { now: 0, floor: 10, cap: 30 };

    /// Budgets from balances already split, for `allows` and `kept`.
    fn split(pairs: &[(&str, u64)], free: u64) -> Budgets {
        Budgets { balances: pairs.iter().map(|(category, balance)| ((*category).to_owned(), *balance)).collect(), free, shortage: None, raid: 0 }
    }

    /// A closed ledger entry: opened with `before` spawns, closed with `after`, `wealth` and `spent` on troops.
    fn phase(turn: u32, before: u32, after: u32, wealth: u64, spent: u64) -> TurnRecord {
        TurnRecord { turn, troops_before: before, closed: Some(TurnClose { troops: after, wealth: Credits::new(wealth), troops_spent: Credits::new(spent) }) }
    }

    #[test]
    fn the_troops_save_their_share_of_each_turns_earnings_up_to_a_full_reserve() {
        let ledger = [phase(1, 10, 10, 1_000, 0), phase(2, 10, 10, 1_500, 0)];
        let start = fund(&[], TroopStock { now: 10, ..STOCK }, 1_000, 1_000);
        assert_eq!(start.savings, 1_000, "a side with no ledger starts with full savings");
        let rebuilding = [phase(1, 10, 10, 1_000, 0), phase(2, 3, 3, 1_200, 0)];
        assert_eq!(fund(&rebuilding, TroopStock { now: 3, ..STOCK }, 1_500, 1_000).savings, 377, "cleared, then 0.65 of 200, then 0.825 of 300 once boosted");
        assert_eq!(fund(&ledger, TroopStock { now: 10, ..STOCK }, 9_000, 1_000).savings, 3_000, "never past a full reserve of the dearest pack");
    }

    #[test]
    fn a_heavy_loss_clears_the_troop_savings_but_a_dip_does_not() {
        let ledger = [phase(1, 10, 10, 1_000, 0), phase(2, 10, 10, 1_400, 0)];
        assert_eq!(fund(&ledger, TroopStock { now: 3, ..STOCK }, 1_600, 1_000).savings, 130, "cleared, then 0.65 of the 200 earned since");
        let still_short = [phase(1, 10, 3, 1_000, 0), phase(2, 3, 3, 1_400, 0)];
        assert_eq!(fund(&still_short, TroopStock { now: 1, ..STOCK }, 1_600, 1_000).savings, 1_425, "a side already short is not cleared again");
        let dipped = [phase(1, 10, 10, 1_000, 0), phase(2, 7, 7, 1_200, 0)];
        let small = fund(&dipped, TroopStock { now: 7, ..STOCK }, 1_400, 1_000);
        assert_eq!(small.savings, 1_295, "a dip to 7 of 10 keeps the savings");
        assert!(small.shortage.is_some(), "but the troops are still short of a battle");
    }

    #[test]
    fn boosted_troops_reach_half_the_other_savings_on_their_second_short_phase_and_all_on_the_third() {
        let ledger = [phase(1, 10, 10, 1_000, 0), phase(2, 3, 3, 1_200, 0), phase(3, 3, 3, 1_400, 0)];
        let first = fund(&ledger[..1], TroopStock { now: 3, ..STOCK }, 1_200, 1_000).shortage.expect("short");
        let second = fund(&ledger[..2], TroopStock { now: 3, ..STOCK }, 1_400, 1_000).shortage.expect("short");
        let third = fund(&ledger, TroopStock { now: 3, ..STOCK }, 1_600, 1_000).shortage.expect("short");
        assert_eq!([first, second, third].map(|shortage| (shortage.turns, shortage.boosted(), shortage.reach())), [(0, false, 0.0), (1, true, EARLY_REACH), (2, true, 1.0)]);
        assert_eq!(first.seed, third.seed, "one seed for the whole run");
        assert!(fund(&ledger, TroopStock { now: 10, ..STOCK }, 1_600, 1_000).shortage.is_none(), "a covered stock is in no shortage");
        let with_free = |shortage| Budgets { shortage: Some(shortage), ..split(&[(REINFORCEMENTS, 100)], 1_000) };
        assert!(!with_free(first).allows(REINFORCEMENTS, 1_000, true) && with_free(second).allows(REINFORCEMENTS, 1_000, true), "free credits from the second phase");
        let heroes = |shortage, raid| Budgets { shortage: Some(shortage), raid, ..split(&[(REINFORCEMENTS, 100), ("heroes", 2_000)], 0) };
        let mut early = heroes(second, 1_000);
        assert!(early.allows(REINFORCEMENTS, 1_100, true) && !early.allows(REINFORCEMENTS, 1_200, true), "half the heroes' 2000");
        early.spend(REINFORCEMENTS, 1_000);
        assert_eq!((early.balances[REINFORCEMENTS], early.balances["heroes"], early.raid), (0, 1_100, 100));
        assert!(heroes(third, 2_000).allows(REINFORCEMENTS, 2_100, true), "all of it from the third");
    }

    #[test]
    fn a_full_stock_saves_nothing_more() {
        let ledger = [phase(1, 30, 30, 1_000, 2_000), phase(2, 30, 30, 1_600, 2_500)];
        assert_eq!(fund(&ledger, TroopStock { now: 30, ..STOCK }, 2_000, 1_000).savings, 500, "full savings less the 500 spent");
    }

    #[test]
    fn the_others_share_what_the_troops_neither_spent_nor_saved() {
        let shop = ShopView { items: Vec::new(), ..crate::fixture::view(&crate::fixture::campaign("classic", "all-planets"), gc_content::Side::A).shop.expect("a commander sees the shop") };
        let dearest = BTreeMap::from([(REINFORCEMENTS, 1_000), ("upgrades", 5_000), ("vehicles", 5_000), ("heroes", 5_000)]);
        let drained = [phase(1, 10, 10, 2_000, 0)];
        let budgets = Budgets::new(&shop, &BTreeMap::new(), 2_000, &drained, TroopStock { now: 0, ..STOCK }, &ALL, &dearest);
        assert_eq!(budgets.balances[REINFORCEMENTS], 0, "a heavy loss cleared the troops' savings");
        let others: u64 = ["upgrades", "vehicles", "heroes"].iter().map(|category| budgets.balances[*category]).sum();
        assert!(others >= 1_990, "the cleared savings went to the others: {budgets:?}");
        assert!(budgets.balances["upgrades"] > budgets.balances["heroes"], "14 against 10.5: {budgets:?}");
    }

    #[test]
    fn no_category_holds_more_than_its_dearest_row_and_the_rest_is_free() {
        let shop = ShopView { items: Vec::new(), ..crate::fixture::view(&crate::fixture::campaign("classic", "all-planets"), gc_content::Side::A).shop.expect("a commander sees the shop") };
        let dearest = BTreeMap::from([(REINFORCEMENTS, 1_000), ("upgrades", 800), ("vehicles", 1_500), ("heroes", 2_500)]);
        let budgets = Budgets::new(&shop, &BTreeMap::new(), 20_000, &[], TroopStock { now: 10, ..STOCK }, &ALL, &dearest);
        assert_eq!(budgets.balances[REINFORCEMENTS], 1_000);
        assert_eq!(budgets.balances["heroes"], 2_500);
        assert_eq!(budgets.free, 20_000 - 1_000 - 800 - 1_500 - 2_500);
        let small = Budgets::new(&shop, &BTreeMap::new(), 2_000, &[], TroopStock { now: 10, ..STOCK }, &ALL, &dearest);
        assert_eq!(small.free, 0);
        assert!(small.balances[REINFORCEMENTS] == 1_000 && small.balances["heroes"] < 2_500, "{small:?}");
    }

    #[test]
    fn short_troops_rebuild_only_from_their_savings_but_a_reserve_may_grow_from_free_credits() {
        let mut budgets = split(&[(REINFORCEMENTS, 600), ("heroes", 2_000), ("upgrades", 300)], 1_000);
        assert!(budgets.allows(REINFORCEMENTS, 600, true) && !budgets.allows(REINFORCEMENTS, 700, true), "short: savings only");
        assert!(budgets.allows(REINFORCEMENTS, 1_600, false), "stocking past one pack may use free credits");
        assert!(!budgets.allows("heroes", 3_500, false) && budgets.allows("other", 9_999, true));
        budgets.spend("heroes", 500);
        assert_eq!(budgets.kept(), 600 + 1_500 + 300, "the troops' savings are kept from ships too");
    }

    #[test]
    fn a_category_with_nothing_to_buy_gives_its_share_away() {
        let shares = shares(&[REINFORCEMENTS, "vehicles", "heroes"]);
        assert!(shares.iter().all(|(category, _)| *category != "upgrades"));
        assert!((shares.iter().map(|(_, share)| share).sum::<f64>() - 1.0).abs() < 1e-9 && (shares[0].1 - 0.5).abs() < 1e-9, "{shares:?}");
    }
}
