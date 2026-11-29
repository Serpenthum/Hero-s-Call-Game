// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const table = vi.hoisted(() => ({ props: null as any }));
vi.mock('./survival/SurvivalTable', () => ({
  default: (props: any) => {
    table.props = props;
    return null;
  },
}));

import SurvivalMode from './SurvivalMode';
import type { SurvivalRun } from '../survival/useSurvivalRun';
import { cleanup, render } from '../testing/dom';

const run = {
  state: null, pending: null, packReveal: [], startError: null,
  start: vi.fn(), abandon: vi.fn(), ackResult: vi.fn(), ackPacks: vi.fn(),
} as SurvivalRun;
const user = { id: 7, victory_points: 40, favorite_heroes: [] };

describe('SurvivalMode', () => {
  afterEach(() => {
    cleanup();
    table.props = null;
  });

  it('draws the Survival table with the run App holds and the search state', () => {
    const onStartBattle = vi.fn();
    const onCancelSearch = vi.fn();
    const onReturnToLobby = vi.fn();
    render(
      <SurvivalMode run={run} user={user} isSearchingForMatch onStartBattle={onStartBattle}
        onCancelSearch={onCancelSearch} onReturnToLobby={onReturnToLobby} />,
    );
    expect(table.props.run).toBe(run);
    expect(table.props.user).toBe(user);
    expect(table.props.searching).toBe(true);
    expect(table.props.onFindBattle).toBe(onStartBattle);
    expect(table.props.onReturnToLobby).toBe(onReturnToLobby);
    table.props.onCancelSearch();
    expect(onCancelSearch).toHaveBeenCalledTimes(1);
  });

  it('draws nothing without a signed-in player', () => {
    render(<SurvivalMode run={run} onStartBattle={() => {}} onReturnToLobby={() => {}} />);
    expect(table.props).toBeNull();
  });
});
