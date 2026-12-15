import { createSocket, Socket } from './realtime/client';
import { SocketEvents } from './types';
import config from './config';
import { getAutoEndTurnEnabled } from './battleAnimations';
import { getAuthToken } from './authSession';

// A short heartbeat, so a dropped network is noticed within seconds (the server is told the interval
// when we log in, and drops a seated player after about 20 s of silence)
export const HEARTBEAT_MS = 8000;
const PONG_TIMEOUT_MS = 5000;

class SocketService {
  private socket: Socket<SocketEvents> | null = null;
  private reconnectAttempts = 0;
  private removeWindowListeners: (() => void) | null = null;
  private socketListeners = new Set<(socket: Socket<SocketEvents> | null) => void>();
  private actionSentListeners = new Set<() => void>();

  // Tells fn each time a battle action (attack or ability) is sent; the tutorial's 'anim' release counts them
  onActionSent(fn: () => void): () => void {
    this.actionSentListeners.add(fn);
    return () => { this.actionSentListeners.delete(fn); };
  }

  private notifyActionSent() {
    for (const fn of [...this.actionSentListeners]) fn();
  }

  // Tells fn whenever the socket object is created, replaced or dropped (fn gets the new one, or null).
  // Components that mount before the app connects, or outlive a replaced socket, re-attach through this.
  onSocketChange(fn: (socket: Socket<SocketEvents> | null) => void): () => void {
    this.socketListeners.add(fn);
    return () => { this.socketListeners.delete(fn); };
  }

  private notifySocketChange() {
    for (const fn of [...this.socketListeners]) fn(this.socket);
  }

  connect(): Socket<SocketEvents> {
    // One socket per login: a socket that is reconnecting is reused, never replaced. A socket the
    // server kicked (or that was closed) never comes back, so it is replaced.
    if (this.socket && !this.socket.isStopped()) {
      return this.socket;
    }
    if (this.socket) this.disconnect(false);

    // While logged in, keep trying to reconnect for as long as it takes (the backoff caps at 5 s)
    this.socket = createSocket(config.SOCKET_URL, {
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      pingIntervalMs: HEARTBEAT_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
    });
    this.watchWindow();

    this.socket.on('connect', () => {
      console.log('Connected to server');
      this.reconnectAttempts = 0;
      this.setAutoEndTurn(getAutoEndTurnEnabled());
    });

    this.socket.on('disconnect', (reason) => {
      console.log('Disconnected from server:', reason);
    });

    (this.socket as any).on('reconnect', (attemptNumber: number) => {
      console.log('Reconnected after', attemptNumber, 'attempts');
      this.reconnectAttempts = 0;
    });

    (this.socket as any).on('reconnect_error', (error: any) => {
      console.error('Reconnection failed:', error);
      this.reconnectAttempts++;
    });

    this.notifySocketChange();
    return this.socket;
  }

  disconnect(notify = true) {
    this.removeWindowListeners?.();
    this.removeWindowListeners = null;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      if (notify) this.notifySocketChange();
    }
  }

  // Phones freeze background pages and drop their sockets without telling us. Check the connection
  // as soon as the page is back in view or the network returns; drop it at once when the network goes.
  private watchWindow() {
    if (typeof window === 'undefined') return;
    const check = () => this.socket?.probe(3000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    const onOffline = () => this.socket?.dropConnection();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', check);
    window.addEventListener('offline', onOffline);
    this.removeWindowListeners = () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', check);
      window.removeEventListener('offline', onOffline);
    };
  }

  getSocket(): Socket<SocketEvents> | null {
    return this.socket;
  }

  isConnected(): boolean {
    return this.socket?.connected || false;
  }

  // Authentication method
  authenticate(userId: number) {
    this.socket?.emit('authenticate', { userId, token: getAuthToken(), heartbeatMs: HEARTBEAT_MS });
  }

  // Reconnection method
  // Takes back our seat in a game we dropped out of. The server checks the logged-in account owns it.
  reconnectToGame(gameId?: string) {
    console.log(`🔄 SocketService reconnecting to game: ${gameId ?? '(any held seat)'}`);
    this.socket?.emit('reconnect-game', { gameId });
  }

  // Game-specific methods
  joinGame(playerName: string, mode: 'draft' | 'random' = 'draft') {
    console.log(`📡 SocketService joining game with name: "${playerName}", mode: ${mode}`);
    this.socket?.emit('join-game', { name: playerName, mode });
  }

  joinSurvivalGame(playerName: string, team: any[]) {
    console.log(`📡 SocketService joining survival game with name: "${playerName}", team: ${team.map(h => h.name).join(', ')}`);
    this.socket?.emit('join-survival-game', { name: playerName, team });
  }

  cancelSurvivalSearch() {
    this.socket?.emit('cancel-survival-search');
  }

  setAutoEndTurn(enabled: boolean) {
    this.socket?.emit('set-auto-end-turn', enabled);
  }

  joinTutorial(name: string) {
    this.socket?.emit('join-tutorial', { name });
  }

  tutorialContinue(hold: 'intro' | 'log' | 'poison' | 'anim') {
    this.socket?.emit('tutorial-continue', { hold });
  }

  skipTutorial() {
    this.socket?.emit('tutorial-skip');
  }

  cancelSearch() {
    this.socket?.emit('cancel-search');
  }

  createFriendlyRoom(roomName: string, playerName: string) {
    console.log(`📡 SocketService creating friendly room "${roomName}" with name: "${playerName}"`);
    this.socket?.emit('create-friendly-room', { roomName, playerName });
  }

  joinFriendlyRoom(roomName: string, playerName: string) {
    console.log(`📡 SocketService joining friendly room "${roomName}" with name: "${playerName}"`);
    this.socket?.emit('join-friendly-room', { roomName, playerName });
  }

  banCard(cardName: string) {
    this.socket?.emit('ban-card', { cardName });
  }

  pickCard(cardName: string) {
    this.socket?.emit('pick-card', { cardName });
  }

  setAttackOrder(heroOrder: string[]) {
    this.socket?.emit('set-attack-order', { heroOrder });
  }

  rollInitiative() {
    this.socket?.emit('roll-initiative');
  }

  chooseTurnOrder(goFirst: boolean) {
    this.socket?.emit('choose-turn-order', { goFirst });
  }

  selectTarget(targetId: string) {
    console.log('📡 SocketService sending select-target:', targetId);
    this.socket?.emit('select-target', { targetId });
  }

  basicAttack(targetId: string) {
    if (!this.socket) return;
    this.notifyActionSent();
    this.socket.emit('basic-attack', { targetId });
  }

  useAbility(abilityIndex: number, targetId: string, allyTargetId?: string) {
    if (!this.socket) return;
    this.notifyActionSent();
    this.socket.emit('use-ability', { abilityIndex, targetId, allyTargetId });
  }

  useTimekeeperSelectedAbility(timekeeperTargetId: string, allyTargetId: string, selectedAbilityIndex: number) {
    if (!this.socket) return;
    this.notifyActionSent();
    this.socket.emit('use-timekeeper-selected-ability', { 
      timekeeperTargetId, 
      allyTargetId, 
      selectedAbilityIndex 
    });
  }

  activateSpecial() {
    this.socket?.emit('activate-special');
  }

  endTurn() {
    this.socket?.emit('end-turn');
  }

  // Hack: hand the stolen hero back (Return control replaces End Turn while a hero is controlled)
  returnControl() {
    this.socket?.emit('return-control');
  }

  surrenderGame() {
    this.socket?.emit('surrender-game');
  }

  autoDraft() {
    this.socket?.emit('auto-draft');
  }

  abandonDraft() {
    console.log('📡 SocketService sending abandon-draft');
    this.socket?.emit('abandon-draft');
  }

  reconnectGame(gameId: string, playerName: string) {
    this.socket?.emit('reconnect-game', { gameId, playerName });
  }

  // Survival state methods
  getSurvivalState() {
    this.socket?.emit('get-survival-state');
  }

  // Pays the entry and starts a run: the server answers 'survival-state-update' type 'start', or 'survival-start-failed'
  startSurvivalRun() {
    this.socket?.emit('start-survival-run');
  }

  // The special packs have been opened: the server forgets them (no reply)
  markSurvivalPacksSeen() {
    this.socket?.emit('survival-packs-seen');
  }

  getQuests() {
    this.socket?.emit('get-quests');
  }

  // Asks for the reveals not seen yet; the server answers 'reveals' (an old server never answers)
  getReveals() {
    this.socket?.emit('get-reveals');
  }

  // Reveals that have played: the server deletes them for every device
  markRevealsSeen(ids: number[]) {
    if (ids.length === 0) return;
    this.socket?.emit('reveals-seen', { ids });
  }

  // Round-trip time to the server in ms, or null if it didn't answer within 5s.
  ping(): Promise<number | null> {
    return new Promise(resolve => {
      const socket = this.socket as any;
      if (!socket?.connected) {
        resolve(null);
        return;
      }
      const start = performance.now();
      socket.timeout(5000).emit('latency-ping', (err: unknown) => {
        resolve(err ? null : Math.round(performance.now() - start));
      });
    });
  }

  resetSurvivalState() {
    this.socket?.emit('reset-survival-state');
  }

  returnToLobby() {
    console.log('📡 SocketService sending return-to-lobby');
    this.socket?.emit('return-to-lobby');
  }

  // Friends system methods
  getOnlinePlayers() {
    this.socket?.emit('get-online-players');
  }

  sendFriendRequest(username: string) {
    this.socket?.emit('send-friend-request', { username });
  }

  respondToFriendRequest(requesterId: number, accept: boolean) {
    this.socket?.emit('respond-friend-request', { requesterId, accept });
  }

  getFriendRequests() {
    this.socket?.emit('get-friend-requests');
  }

  removeFriend(friendId: number) {
    this.socket?.emit('remove-friend', { friendId });
  }

  challengeFriend(friendId: number) {
    this.socket?.emit('challenge-friend', { friendId });
  }

  cancelChallenge() {
    this.socket?.emit('cancel-challenge');
  }

  respondToChallenge(challengerId: number, accept: boolean) {
    this.socket?.emit('respond-challenge', { challengerId, accept });
  }

  sendMessage(targetUserId: number, message: string) {
    this.socket?.emit('send-message', { targetUserId, message });
  }

  getMessages(targetUserId: number, limit?: number) {
    this.socket?.emit('get-messages', { targetUserId, limit });
  }

  // Unread messages per sender (answered with unread-messages-response)
  getUnreadMessages() {
    this.socket?.emit('get-unread-messages');
  }

  // Everything this friend sent the player has been read
  markMessagesRead(fromUserId: number) {
    this.socket?.emit('mark-messages-read', { fromUserId });
  }

  // Spectator methods
  getSpectatableGames() {
    this.socket?.emit('get-spectatable-games');
  }

  checkPlayerSpectatable(playerId: string) {
    this.socket?.emit('check-player-spectatable', { playerId });
  }

  spectateGame(gameId: string, spectatingPlayerId: string) {
    console.log('📡 SocketService spectating game:', gameId, 'watching player:', spectatingPlayerId);
    this.socket?.emit('spectate-game', { gameId, spectatingPlayerId });
  }

  leaveSpectate() {
    console.log('📡 SocketService leaving spectate');
    this.socket?.emit('leave-spectate');
  }

  getSpectatorInfo(gameId: string) {
    this.socket?.emit('get-spectator-info', { gameId });
  }
}

export const socketService = new SocketService();
