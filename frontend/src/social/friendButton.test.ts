import { describe, expect, it } from 'vitest';
import { friendButton, isFriendName } from './friendButton';

describe('isFriendName', () => {
  const presence = {
    friendIds: [2, 5],
    onlinePlayers: [{ id: 2, username: 'Mira' }, { id: 3, username: 'Thorn' }],
    offlineFriends: [{ id: 5, username: 'Zed' }],
  };

  it('finds an online friend, whatever the capitals', () => {
    expect(isFriendName('mira', presence)).toBe(true);
  });

  it('finds an offline friend', () => {
    expect(isFriendName('Zed', presence)).toBe(true);
  });

  it('does not count an online player who is not a friend', () => {
    expect(isFriendName('Thorn', presence)).toBe(false);
  });

  it('copes with an empty answer', () => {
    expect(isFriendName('Mira', {})).toBe(false);
  });
});

describe('friendButton', () => {
  it('waits, disabled, until the friends list is known', () => {
    expect(friendButton({ isFriend: null, request: 'none', error: null })).toEqual({ kind: 'loading', label: 'Add friend', disabled: true });
  });

  it('offers Add friend to a player who is not a friend', () => {
    expect(friendButton({ isFriend: false, request: 'none', error: null })).toEqual({ kind: 'add', label: 'Add friend', disabled: false });
  });

  it('shows Request sent once pressed', () => {
    expect(friendButton({ isFriend: false, request: 'sent', error: null })).toEqual({ kind: 'sent', label: 'Request sent', disabled: true });
  });

  it('shows a disabled Friends for a friend', () => {
    expect(friendButton({ isFriend: true, request: 'none', error: null })).toEqual({ kind: 'friends', label: 'Friends', disabled: true });
  });

  it("shows the server's error in the button's place", () => {
    expect(friendButton({ isFriend: false, request: 'sent', error: 'Friend request already sent' })).toEqual({ kind: 'error', label: 'Friend request already sent' });
  });

  it('reads "Already friends" as Friends', () => {
    expect(friendButton({ isFriend: false, request: 'sent', error: 'Already friends' }).kind).toBe('friends');
  });
});
