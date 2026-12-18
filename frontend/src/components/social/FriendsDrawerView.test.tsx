// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import FriendsDrawerView, { type FriendsDrawerViewProps } from './FriendsDrawerView';
import type { FriendRow } from '../../social/friendSections';
import { buttonByText, cleanup, click, render } from '../../testing/dom';

const friend = (id: number, username: string, online: boolean, inBattle = false, unread = 0): FriendRow => ({ id, username, icon: null, online, inBattle, unread });
const mira = friend(2, 'Mira', true, false, 2);
const thorn = friend(3, 'Thorn', true, true);
const bex = friend(5, 'Bex', false);

const props = (over: Partial<FriendsDrawerViewProps> = {}): FriendsDrawerViewProps => ({
  currentUserId: 1,
  requests: [{ id: 9, username: 'Juno', created_at: '' }],
  online: [mira, thorn],
  offline: [bex],
  error: null,
  addSent: false,
  chat: null,
  onClose: vi.fn(), onRespond: vi.fn(), onAddFriend: vi.fn(), onChallenge: vi.fn(), onMessage: vi.fn(),
  onWatch: vi.fn(), onRemove: vi.fn(), onBack: vi.fn(), onSend: vi.fn(),
  ...over,
});

const rowButton = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('.fd-rb')).find(b => b.textContent?.includes(name));

afterEach(cleanup);

describe('FriendsDrawerView: the list', () => {
  it('lists requests, online friends, offline friends and Add friend, in that order, with counts', () => {
    const root = render(<FriendsDrawerView {...props()} />);
    expect(Array.from(root.querySelectorAll('.fd-sec')).map(h => h.textContent)).toEqual(['Requests1', 'Online2', 'Offline1']);
    const text = root.textContent || '';
    expect(text.indexOf('Juno')).toBeLessThan(text.indexOf('Mira'));
    expect(text.indexOf('Thorn')).toBeLessThan(text.indexOf('Bex'));
    expect(text.indexOf('Bex')).toBeLessThan(text.indexOf('Add friend'));
  });

  it('leaves Requests out when there are none', () => {
    const root = render(<FriendsDrawerView {...props({ requests: [] })} />);
    expect(Array.from(root.querySelectorAll('.fd-sec')).map(h => h.textContent)).toEqual(['Online2', 'Offline1']);
  });

  it('shows a status chip, the unread count and Watch on an in-battle row', () => {
    const root = render(<FriendsDrawerView {...props()} />);
    expect(rowButton(root, 'Mira')?.textContent).toBe('MMiraIn lobby2');
    expect(rowButton(root, 'Thorn')?.textContent).toBe('TThornIn battle');
    const all = props();
    cleanup();
    const again = render(<FriendsDrawerView {...all} />);
    click(buttonByText(again, 'Watch'));
    expect(all.onWatch).toHaveBeenCalledWith(thorn);
  });

  it('answers a request', () => {
    const all = props();
    const root = render(<FriendsDrawerView {...all} />);
    click(root.querySelector('[aria-label="Accept Juno"]'));
    click(root.querySelector('[aria-label="Decline Juno"]'));
    expect(all.onRespond).toHaveBeenNthCalledWith(1, 9, true);
    expect(all.onRespond).toHaveBeenNthCalledWith(2, 9, false);
  });

  it('opens a row in place: Challenge, Message and Remove for a friend in the lobby', () => {
    const all = props();
    const root = render(<FriendsDrawerView {...all} />);
    click(rowButton(root, 'Mira'));
    const acts = Array.from(root.querySelectorAll<HTMLButtonElement>('.fd-acts button'));
    expect(acts.map(b => b.textContent)).toEqual(['Challenge', 'Message', 'Remove']);
    expect(acts[0].disabled).toBe(false);
    click(acts[1]);
    expect(all.onMessage).toHaveBeenCalledWith(mira);
    expect(root.querySelector('.fd-acts')).toBeNull();
  });

  it('adds Watch and switches Challenge off for a friend in battle', () => {
    const root = render(<FriendsDrawerView {...props()} />);
    click(rowButton(root, 'Thorn'));
    const acts = Array.from(root.querySelectorAll<HTMLButtonElement>('.fd-acts button'));
    expect(acts.map(b => b.textContent)).toEqual(['Challenge', 'Message', 'Watch', 'Remove']);
    expect(acts[0].disabled).toBe(true);
  });

  it('has no Block or Report button', () => {
    const root = render(<FriendsDrawerView {...props({ initialOpenRow: 2 })} />);
    expect(buttonByText(root, 'Block')).toBeUndefined();
    expect(buttonByText(root, 'Report')).toBeUndefined();
  });

  it('shows a failed action as one line and keeps the list', () => {
    const root = render(<FriendsDrawerView {...props({ error: 'User not found' })} />);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('User not found');
    expect(rowButton(root, 'Mira')).toBeDefined();
  });
});

describe('FriendsDrawerView: a conversation', () => {
  const message = (id: number, sender: number, text: string) => ({
    id, sender_id: sender, receiver_id: sender === 1 ? 2 : 1, sender_username: '', receiver_username: '', message: text, created_at: '2026-12-15 16:10:00',
  });
  const chat = { friend: { id: 2, username: 'Mira' }, status: 'lobby' as const, messages: [message(1, 2, 'Rematch?'), message(2, 1, 'Ready')] };

  it('shows the friend, their status and the bubbles: mine on the right', () => {
    const root = render(<FriendsDrawerView {...props({ chat })} />);
    expect(root.querySelector('.fd-head')?.textContent).toBe('MMiraIn lobby');
    const bubbles = Array.from(root.querySelectorAll('.fd-m'));
    expect(bubbles.map(b => b.classList.contains('fd-m--me'))).toEqual([false, true]);
    expect(root.querySelector('.fd-body')).toBeNull();
  });

  it('sends a quick message straight away', () => {
    const all = props({ chat });
    const root = render(<FriendsDrawerView {...all} />);
    expect(Array.from(root.querySelectorAll('.fd-q')).map(b => b.textContent)).toEqual(['Good game', 'Nice roll!', 'One more?']);
    click(buttonByText(root, 'Nice roll!'));
    expect(all.onSend).toHaveBeenCalledWith('Nice roll!');
  });

  it('goes back to the list', () => {
    const all = props({ chat });
    const root = render(<FriendsDrawerView {...all} />);
    click(root.querySelector('[aria-label="Back to friends"]'));
    expect(all.onBack).toHaveBeenCalled();
  });
});
