"""Fits P(side a wins) from the stock difference between sides in a batch run, by logistic regression.

Features (Bradley-Terry form, side a positive, side b negative):
  - one per battle-point band: sqrt(side a's stock of reinforcements at that price) - sqrt(side b's), so any
    reinforcement with the same price counts as the same unit and more of one has diminishing returns;
  - gun: side a's bot gun tier - side b's;
  - the intercept: side a's (team 1's) edge with equal stock, which includes the idle host player on team 1.
Two models share those features:
  - win: P(side a wins the match), one trial per match;
  - kills: P(side a scores a given kill), one trial per kill, so how close a match was counts (100-98 is near even,
    100-40 is lopsided) and a match carries far more signal than its winner alone. In Blast a team's lives left are
    the kill target less the other team's kills, so the kill share is the lives-left margin.
Ties are dropped. 20% of the matches, stratified by setup, are held back to check accuracy and calibration.

Usage: python scripts/outcome/fit.py <run dir> [--by item] [--seed 1]
Reads <run dir>/matches.csv and bp.json (from parse.mjs); writes <run dir>/model.json.
"""

import argparse
import csv
import json
import math
from collections import defaultdict
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss
from sklearn.model_selection import train_test_split


def read_rows(run_dir: Path) -> list[dict]:
    """Finished, untied matches from the run's CSV."""
    with open(run_dir / "matches.csv", newline="", encoding="utf-8") as handle:
        return [row for row in csv.DictReader(handle) if row["winner_side"] in ("a", "b")]


def stock_columns(rows: list[dict]) -> dict[str, list[tuple[str, str]]]:
    """The stock columns per side: (column, item) pairs."""
    columns = {"a": [], "b": []}
    for name in rows[0]:
        for side in ("a", "b"):
            prefix = f"stock_{side}_"
            if name.startswith(prefix):
                columns[side].append((name, name[len(prefix):]))
    return columns


def group_of(item: str, by: str, bp: dict[str, int]) -> str:
    """The feature an item's stock counts toward: its battle-point band, or the item itself."""
    if by == "item":
        return item
    if item not in bp:
        raise SystemExit(f"No battle-point price for {item} in bp.json; fit with --by item or check the kept [GCKitLim] lines")
    return f"bp{bp[item]}"


def features(rows: list[dict], by: str, bp: dict[str, int]) -> tuple[np.ndarray, list[str]]:
    """The design matrix: one column per stock group (sqrt a - sqrt b), then the gun tier difference."""
    columns = stock_columns(rows)
    groups = sorted({group_of(item, by, bp) for side in columns for _, item in columns[side]})
    matrix = []
    for row in rows:
        totals = {side: defaultdict(float) for side in ("a", "b")}
        for side in ("a", "b"):
            for column, item in columns[side]:
                totals[side][group_of(item, by, bp)] += float(row[column] or 0)
        values = [math.sqrt(totals["a"][group]) - math.sqrt(totals["b"][group]) for group in groups]
        values.append(float(row["gun_a"]) - float(row["gun_b"]))
        matrix.append(values)
    return np.array(matrix), [*groups, "gun"]


def calibration(probabilities: np.ndarray, outcomes: np.ndarray, bins: int = 5) -> list[tuple[str, int, float, float]]:
    """Per probability bin: range, matches, mean predicted and observed side-a win rate."""
    table = []
    edges = np.linspace(0, 1, bins + 1)
    for low, high in zip(edges[:-1], edges[1:]):
        inside = (probabilities >= low) & ((probabilities < high) if high < 1 else (probabilities <= high))
        if inside.any():
            table.append((f"{low:.1f}-{high:.1f}", int(inside.sum()), float(probabilities[inside].mean()), float(outcomes[inside].mean())))
    return table


def main() -> None:
    """Fits, prints the weights and held-out checks, and writes model.json."""
    parser = argparse.ArgumentParser()
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--by", choices=["bp", "item"], default="bp")
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args()
    rows = read_rows(args.run_dir)
    bp_path = args.run_dir / "bp.json"
    bp = json.loads(bp_path.read_text(encoding="utf-8")) if bp_path.exists() else {}
    x, names = features(rows, args.by, bp)
    y = np.array([1 if row["winner_side"] == "a" else 0 for row in rows])
    setups = [row["setup"] for row in rows]
    print(f"{len(rows)} untied matches, {len(set(setups))} setups, side a won {y.mean():.0%}")

    kills = np.array([[float(row["kills_a"]), float(row["kills_b"])] for row in rows])
    spawns = np.array([[float(row["reinforcement_spawns_a"] or 0), float(row["spawns_a"] or 0), float(row["reinforcement_spawns_b"] or 0), float(row["spawns_b"] or 0)] for row in rows])
    print(f"reinforcement spawns: side a {spawns[:, 0].sum():.0f} of {spawns[:, 1].sum():.0f} ({spawns[:, 0].sum() / max(spawns[:, 1].sum(), 1):.1%}), side b {spawns[:, 2].sum():.0f} of {spawns[:, 3].sum():.0f} ({spawns[:, 2].sum() / max(spawns[:, 3].sum(), 1):.1%})")
    indices = np.arange(len(rows))
    train_i, test_i = train_test_split(indices, test_size=0.2, random_state=args.seed, stratify=setups)
    train_x, test_x, train_y, test_y = x[train_i], x[test_i], y[train_i], y[test_i]
    model = LogisticRegression(C=1e9, max_iter=1000).fit(train_x, train_y)
    held = model.predict_proba(test_x)[:, 1]
    base = np.full(len(test_y), train_y.mean())
    accuracy = float(((held >= 0.5) == test_y).mean())
    print(f"\nweights (log-odds for side a; stock groups per sqrt(unit), gun per tier), fitted on {len(train_y)}:")
    print(f"  intercept (side a / team 1 edge)  {model.intercept_[0]:+.3f}")
    for name, weight in zip(names, model.coef_[0]):
        print(f"  {name:32s} {weight:+.3f}")
    print(f"\nheld back {len(test_y)}: accuracy {accuracy:.0%} (always the majority: {max(test_y.mean(), 1 - test_y.mean()):.0%})")
    print(f"  Brier {brier_score_loss(test_y, held):.3f} (base rate {brier_score_loss(test_y, base):.3f}), log loss {log_loss(test_y, held, labels=[0, 1]):.3f} (base rate {log_loss(test_y, base, labels=[0, 1]):.3f})")
    print("  calibration (predicted vs observed side-a win rate):")
    for span, count, predicted, observed in calibration(held, test_y):
        print(f"    {span}: {count:3d} matches, predicted {predicted:.0%}, observed {observed:.0%}")

    # The kill model: each match is two weighted samples, side a's kills as wins and side b's as losses.
    kill_x = np.vstack([train_x, train_x])
    kill_y = np.concatenate([np.ones(len(train_i)), np.zeros(len(train_i))])
    kill_w = np.concatenate([kills[train_i, 0], kills[train_i, 1]])
    kill_model = LogisticRegression(C=1e9, max_iter=1000).fit(kill_x, kill_y, sample_weight=kill_w)
    share = kill_model.predict_proba(test_x)[:, 1]
    observed_share = kills[test_i, 0] / np.maximum(kills[test_i].sum(axis=1), 1)
    print(f"\nkill model (log-odds of side a scoring a kill), fitted on {kill_w.sum():.0f} kills:")
    print(f"  intercept (side a / team 1 edge)  {kill_model.intercept_[0]:+.3f}")
    for name, weight in zip(names, kill_model.coef_[0]):
        print(f"  {name:32s} {weight:+.3f}")
    print(f"held back: kill share mean error {np.abs(share - observed_share).mean():.3f}; winner from share > 0.5: {((share >= 0.5) == test_y).mean():.0%}")

    print("\nper setup, all matches (observed vs predicted):")
    every = model.predict_proba(x)[:, 1]
    every_share = kill_model.predict_proba(x)[:, 1]
    for setup in sorted(set(setups)):
        mask = np.array([name == setup for name in setups])
        share_seen = kills[mask, 0].sum() / max(kills[mask].sum(), 1)
        reinforcement = spawns[mask][:, [0, 2]].sum(axis=0)
        print(f"  {setup:28s} n={mask.sum():3d} win a {y[mask].mean():.0%} (model {every[mask].mean():.0%}), kill share a {share_seen:.1%} (model {every_share[mask].mean():.1%}), reinforcement spawns a/b per match {reinforcement[0] / mask.sum():.1f}/{reinforcement[1] / mask.sum():.1f}")

    out = {
        "by": args.by,
        "intercept": float(model.intercept_[0]),
        "weights": {name: float(weight) for name, weight in zip(names, model.coef_[0])},
        "killModel": {"intercept": float(kill_model.intercept_[0]), "weights": {name: float(weight) for name, weight in zip(names, kill_model.coef_[0])}},
        "battlePoints": bp,
        "matches": len(rows),
        "heldBack": {"matches": len(test_y), "accuracy": accuracy, "brier": float(brier_score_loss(test_y, held))},
    }
    (args.run_dir / "model.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(f"\nwrote {args.run_dir / 'model.json'}")


if __name__ == "__main__":
    main()
