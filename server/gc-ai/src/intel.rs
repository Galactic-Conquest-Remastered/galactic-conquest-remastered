//! What the AI reads of its opponent beyond its own view: the stock the opponent holds and the recruitment centers it
//! owns, from the opponent's own commander view (the user lets the AI see the player's stock).

use gc_content::Side;
use gc_domain::{BonusView, CampaignView, ShopItemView};

use crate::curve::Curve;

/// Opponent strength by the spawns it holds or will soon recruit: half strength at 20 spawns (two packs).
const STRENGTH: Curve = Curve::Saturate { half: 20.0 };
/// Packs a recruitment center's bonus is counted for: about what a side buys of one unit before the next battles.
const RECRUIT_PACKS: f64 = 2.0;
/// Spawns a percent recruitment center is read against: the opponent's pack size is hidden, and bot packs hold 10.
const TYPICAL_PACK: f64 = 10.0;

/// How strong `side` reads from its own view `view`, from 0 (nothing in stock) toward 1: its count-mode stock
/// plus the extra spawns its recruitment centers will add.
pub(crate) fn strength(view: &CampaignView, side: Side) -> f64 {
    let stock: u32 = view
        .shop
        .iter()
        .flat_map(|shop| &shop.items)
        .map(|item| match item {
            ShopItemView::Unit { owned, unlock_mode: false, .. } => *owned,
            _ => 0,
        })
        .sum();
    let faction = &view.factions[side].id;
    let recruited: f64 = view
        .planets
        .iter()
        .filter(|planet| planet.owner == Some(side))
        .flat_map(|planet| &planet.bonuses)
        .filter(|bonus| bonus.factions().is_none_or(|scope| scope.contains(faction)))
        .map(|bonus| match bonus {
            BonusView::RecruitmentCenter { amount, in_percent: true, .. } => f64::from(*amount) * TYPICAL_PACK / 100.0,
            BonusView::RecruitmentCenter { amount, .. } => f64::from(*amount),
            _ => 0.0,
        })
        .sum();
    STRENGTH.at(f64::from(stock) + RECRUIT_PACKS * recruited)
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::ShopItemView;

    use super::strength;
    use crate::fixture;

    #[test]
    fn an_opponent_with_stock_reads_stronger_than_one_without() {
        let mut view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::A);
        let empty = strength(&view, Side::A);
        let shop = view.shop.as_mut().expect("side A has a shop");
        let unit = shop.items.iter_mut().find_map(|item| match item {
            ShopItemView::Unit { owned, unlock_mode: false, .. } => Some(owned),
            _ => None,
        });
        *unit.expect("a count-mode unit") += 30;
        let stocked = strength(&view, Side::A);
        assert!(empty < stocked && stocked < 1.0, "empty {empty}, stocked {stocked}");
    }
}
