// The coin balance a 'victory-points-update' carries: newVictoryPoints, or totalVictoryPoints from a message
// that sends only that. Undefined when it carries neither (the totals then stay as they are).
export interface CoinBalanceUpdate {
  newVictoryPoints?: number;
  totalVictoryPoints?: number;
}

export function coinBalance(data: CoinBalanceUpdate): number | undefined {
  if (typeof data.newVictoryPoints === 'number') return data.newVictoryPoints;
  if (typeof data.totalVictoryPoints === 'number') return data.totalVictoryPoints;
  return undefined;
}

// The app's totals after a coin balance update: the top bar's coins and the account's own (which the Survival
// table reads for "You have N" and its "Need 20 coins" check). The saved copy follows the top bar's coins.
export function withCoinBalance<S extends { victoryPoints: number; user: { victory_points: number } | null }>(
  prev: S, data: CoinBalanceUpdate,
): S {
  const balance = coinBalance(data);
  if (balance === undefined) return prev;
  return {
    ...prev,
    victoryPoints: balance,
    user: prev.user ? { ...prev.user, victory_points: balance } : prev.user,
  };
}
