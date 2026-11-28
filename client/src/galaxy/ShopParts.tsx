// Shared shop card badges and modal action helpers.
import { UsersIcon } from "../ui/icons";

type VoteBadgeProps = {
  votes: number;
  mine: boolean;
};

/** Top-left vote counter badge rendered on every eligible shop plate. */
export function ShopVoteBadge({ votes, mine }: VoteBadgeProps) {
  const cls = [
    "gx-shop-votes",
    mine ? "is-mine" : votes > 0 ? "has-votes" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={cls} aria-label={`${votes} ${votes === 1 ? "vote" : "votes"}`}>
      <UsersIcon />
      <b>{votes}</b>
    </span>
  );
}
