import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, Router } from '@angular/router';
import { combineLatest, firstValueFrom, Subscription } from 'rxjs';
import { distinctUntilChanged, filter, map, take } from 'rxjs/operators';
import { WebRtcSignalingService } from '../../../../core/services/webrtc-signaling.service';
import { AuthService } from '../../../../core/services/auth.service';
import { AppointmentsService } from '../../../../core/services/appointments.service';
import { VideoChatSocketService } from '../../../../core/services/video-chat-socket.service';
import { VideoCallChatPanelComponent } from '../../components/video-call-chat-panel/video-call-chat-panel.component';
import { VideoCallTopbarComponent } from '../../components/video-call-topbar/video-call-topbar.component';
import { VideoCallChatMessage } from '../../models/video-call-chat-message';
import { environment } from '../../../../../environments/environment';

const REMOTE_LEFT_STATUS = 'The other participant left the call';

@Component({
  selector: 'app-video-call',
  standalone: true,
  imports: [MatIconModule, VideoCallChatPanelComponent, VideoCallTopbarComponent],
  templateUrl: './video-call.component.html',
  styleUrl: './video-call.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VideoCallComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly signaling = inject(WebRtcSignalingService);
  private readonly auth = inject(AuthService);
  private readonly appointmentsService = inject(AppointmentsService);
  private readonly chatSocket = inject(VideoChatSocketService);

  @ViewChild('localVideo', { static: true })
  private localVideoRef!: ElementRef<HTMLVideoElement>;

  @ViewChild('remoteVideo', { static: true })
  private remoteVideoRef!: ElementRef<HTMLVideoElement>;

  private readonly subs = new Subscription();

  private roomName = '';
  private localStream: MediaStream | null = null;
  private readonly remoteStream: MediaStream = new MediaStream();

  private peerId: string | null = null;
  private readonly pcs = new Map<string, RTCPeerConnection>();
  /** One automatic retry after INVALID_TOKEN (refresh then reconnect). */
  private retriedAfterInvalidToken = false;
  /** `peer-joined` can arrive before `room-joined`; queue until we know our `peerId`. */
  private readonly pendingPeerJoinIds: string[] = [];
  /** User explicitly ended the call or left the page (skip duplicate teardown in destroy). */
  private userEndedCall = false;
  /** Another participant was in this room at least once (not solo the whole time). */
  private otherJoined = false;
  /** We saw a `peer-left` for someone other than ourselves (signaling disconnect). */
  private peerAnotherLeftSignaling = false;
  private inProgressPatchSent = false;
  private completedPatchSent = false;

  /** Shown in template */
  statusText: string | null = null;
  remoteHasVideo = false;
  /** True after remote peer left while we stayed on the page. */
  remoteDisconnected = false;
  /** Other participant display name in the top bar (falls back to room id). */
  callRoomLabel = '';
  /** Local PiP / chat author label. */
  localDisplayName = 'You';
  /** Local call controls. */
  isMuted = false;
  isVideoOff = false;
  readonly showAppointmentsBack = this.auth.isLoggedIn();
  /** Right-side chat panel UI. */
  chatOpen = false;
  chatConnected = false;
  chatMessages: VideoCallChatMessage[] = [];
  /** Texts just sent locally — used to ignore any accidental server echo. */
  private readonly recentOwnChatTexts = new Set<string>();

  /** Short-lived join / connection hints (both sides). Clears after a few seconds. */
  transientBanner: string | null = null;
  private transientBannerTimer: ReturnType<typeof setTimeout> | null = null;

  async ngOnInit(): Promise<void> {
    const roomName$ = this.route.paramMap.pipe(
      map((p) => p.get('roomName') ?? ''),
      filter(Boolean)
    );
    const token$ = this.route.queryParamMap.pipe(map((q) => q.get('token') ?? ''));
    const guestName$ = this.route.queryParamMap.pipe(map((q) => q.get('name') ?? ''));

    const { roomName, token: queryTokenRaw, guestName } = await firstValueFrom(
      combineLatest([roomName$, token$, guestName$]).pipe(
        take(1),
        map(([roomName, token, guestName]) => ({ roomName, token, guestName }))
      )
    );

    this.roomName = roomName;
    this.callRoomLabel = decodeURIComponent(roomName);

    /**
     * Prefer the in-memory access token from login (same JWT REST uses). A stale `?token=` in the
     * URL often overrides it and causes `INVALID_TOKEN` on `/webrtc` if that JWT was from another
     * environment or expired.
     */
    const queryToken = decodeQueryTokenParam(queryTokenRaw);
    const sessionToken = this.auth.getAccessToken()?.trim() ?? '';
    const accessToken = sessionToken || queryToken || undefined;

    // Resolve names before joining so both windows get labels even for guest/incognito.
    await this.resolveCallParticipantLabels(guestName, accessToken);

    this.signaling.connect(accessToken);
    this.connectChat(accessToken);

    this.subs.add(
      this.signaling.error$.subscribe((err) => {
        void this.handleSignalingError(err);
      })
    );

    // Start local media first.
    this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    this.attachLocal(this.localStream);

    // Wire signaling listeners (dedupe identical `room-joined` bursts from the server).
    this.subs.add(
      this.signaling.roomJoined$.pipe(
        distinctUntilChanged(
          (a, b) =>
            a.peerId === b.peerId &&
            JSON.stringify(a.peers ?? []) === JSON.stringify(b.peers ?? [])
        )
      ).subscribe((p) => {
        this.peerId = p.peerId;
        if (!this.inProgressPatchSent && this.isLikelyMongoAppointmentId(this.roomName)) {
          this.patchAppointmentInProgressOnce();
        }
        const hadBeenAloneAfterRemoteLeft = this.remoteDisconnected;
        const hasOtherInRoster = (p.peers ?? []).some((peer) => peer.peerId !== p.peerId);
        const hasPendingJoin = this.pendingPeerJoinIds.length > 0;
        if (hasOtherInRoster || hasPendingJoin) {
          this.clearRemoteAloneUiState();
        }
        this.flushPendingPeerJoins();
        for (const peer of p.peers || []) {
          if (peer.peerId === p.peerId) continue;
          this.applyRemoteDisplayName(peer.displayName);
          void this.ensurePeerConnection(peer.peerId, this.shouldInitiateOffer(peer.peerId));
        }
        const othersInRoom = (p.peers ?? []).filter((peer) => peer.peerId !== p.peerId);
        if (othersInRoom.length > 0) {
          this.otherJoined = true;
          if (hadBeenAloneAfterRemoteLeft) {
            this.showTransient('A participant rejoined the call.');
          } else {
            this.showTransient('Another participant is already in this call.');
          }
        } else {
          this.showTransient('You joined the call. Waiting for others…');
        }
        this.cdr.markForCheck();
      })
    );
    this.subs.add(
      this.signaling.peerJoined$.subscribe((p) => {
        if (this.peerId && p.peerId === this.peerId) return;
        if (!this.peerId) {
          if (!this.pendingPeerJoinIds.includes(p.peerId)) {
            this.pendingPeerJoinIds.push(p.peerId);
          }
          this.applyRemoteDisplayName(p.displayName);
          return;
        }
        this.clearRemoteAloneUiState();
        this.otherJoined = true;
        this.applyRemoteDisplayName(p.displayName);
        this.showTransient('Another participant joined the call.');
        void this.ensurePeerConnection(p.peerId, this.shouldInitiateOffer(p.peerId));
      })
    );
    this.subs.add(
      this.signaling.peerLeft$.subscribe((p) => {
        this.clearTransientBanner();
        if (!this.peerId || p.peerId !== this.peerId) {
          this.peerAnotherLeftSignaling = true;
        }
        this.closePeer(p.peerId);
        if (!this.userEndedCall) {
          this.statusText = REMOTE_LEFT_STATUS;
        }
        if (this.pcs.size === 0) {
          this.clearRemoteStreamTracks();
          this.remoteHasVideo = false;
          if (!this.userEndedCall) {
            this.remoteDisconnected = true;
          }
        }
        this.syncRemotePreview();
        this.maybePatchAppointmentCompleted();
        this.cdr.markForCheck();
      })
    );
    this.subs.add(
      this.signaling.offer$.subscribe((p) => {
        void this.onOffer(p.fromPeerId, p.sdp);
      })
    );
    this.subs.add(
      this.signaling.answer$.subscribe((p) => {
        void this.onAnswer(p.fromPeerId, p.sdp);
      })
    );
    this.subs.add(
      this.signaling.iceCandidate$.subscribe((p) => {
        void this.onIceCandidate(p.fromPeerId, p.candidate);
      })
    );

    // Join room via signaling server (always share a display name for the other window).
    this.signaling.joinRoom(this.roomName, this.localDisplayName);
    this.chatSocket.joinRoom(this.roomName, this.localDisplayName);

    this.attachRemote(this.remoteStream);
  }

  ngOnDestroy(): void {
    this.clearTransientBanner();
    this.teardownMediaAndConnections();
    this.subs.unsubscribe();
  }

  /**
   * Only the user who taps End call is sent to appointments. The other peer stays here and sees
   * `peer-left` / statusText (handled in `peerLeft$`).
   */
  endCall(): void {
    this.clearTransientBanner();
    this.userEndedCall = true;
    this.teardownMediaAndConnections();
    if (this.auth.isLoggedIn()) {
      void this.router.navigate(['/appointments']);
      return;
    }
    this.redirectGuestAfterCall();
  }

  /** Optional: leave to appointments after the other party ended (logged-in users only). */
  goToAppointments(): void {
    if (!this.auth.isLoggedIn()) {
      this.endCall();
      return;
    }
    this.clearTransientBanner();
    this.userEndedCall = true;
    this.teardownMediaAndConnections();
    void this.router.navigate(['/appointments']);
  }

  private redirectGuestAfterCall(): void {
    const url = environment.publicSiteUrl?.trim();
    if (url) {
      window.location.assign(url);
      return;
    }
    this.remoteDisconnected = true;
    this.statusText = 'You left the call.';
    this.cdr.markForCheck();
  }

  toggleMute(): void {
    if (!this.localStream) return;
    this.isMuted = !this.isMuted;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !this.isMuted;
    }
    this.cdr.markForCheck();
  }

  toggleVideo(): void {
    if (!this.localStream) return;
    this.isVideoOff = !this.isVideoOff;
    for (const track of this.localStream.getVideoTracks()) {
      track.enabled = !this.isVideoOff;
    }
    this.cdr.markForCheck();
  }

  toggleChat(): void {
    this.chatOpen = !this.chatOpen;
    this.cdr.markForCheck();
  }

  closeChat(): void {
    this.chatOpen = false;
    this.cdr.markForCheck();
  }

  sendChatMessage(rawMessage: string): void {
    const message = rawMessage.trim();
    if (!message) return;

    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.recentOwnChatTexts.add(message);
    this.chatMessages = [
      ...this.chatMessages,
      {
        id: localId,
        author: this.localDisplayName,
        text: message,
        timeLabel: this.formatMessageTime(new Date()),
        own: true,
      },
    ];

    try {
      this.chatSocket.sendMessage(this.roomName, message, this.localDisplayName);
    } catch {
      this.showTransient('Chat is not connected yet.');
    }
    this.cdr.markForCheck();
  }

  private connectChat(accessToken: string | undefined): void {
    this.chatSocket.connect(accessToken);
    this.subs.add(
      this.chatSocket.isConnected$.subscribe((connected) => {
        this.chatConnected = connected;
        this.cdr.markForCheck();
      })
    );
    this.subs.add(
      this.chatSocket.history$.subscribe((payload) => {
        const messages = this.parseChatHistory(payload);
        if (messages.length > 0) {
          this.chatMessages = messages;
          this.cdr.markForCheck();
        }
      })
    );
    this.subs.add(
      this.chatSocket.message$.subscribe((payload) => {
        const message = this.parseChatMessage(payload);
        if (!message) return;

        const normalizedAuthor = message.author.trim().toLowerCase();
        const normalizedLocal = this.localDisplayName.trim().toLowerCase();
        const isOwnAuthor = Boolean(normalizedLocal) && normalizedAuthor === normalizedLocal;

        // Ignore echo of our own send (optimistic bubble already shown).
        if (isOwnAuthor || this.recentOwnChatTexts.has(message.text)) {
          this.recentOwnChatTexts.delete(message.text);
          return;
        }

        this.chatMessages = [...this.chatMessages, message];
        this.cdr.markForCheck();
      })
    );
    this.subs.add(
      this.chatSocket.error$.subscribe(() => {
        this.showTransient('Chat is temporarily unavailable.');
      })
    );
  }

  private parseChatHistory(payload: unknown): VideoCallChatMessage[] {
    const rawMessages = Array.isArray(payload)
      ? payload
      : isRecord(payload) && Array.isArray(payload['messages'])
        ? payload['messages']
        : [];

    return rawMessages
      .map((item, index) => this.parseChatMessage(item, `history-${index}`))
      .filter((message): message is VideoCallChatMessage => message !== null);
  }

  private parseChatMessage(payload: unknown, fallbackId = `remote-${Date.now()}`): VideoCallChatMessage | null {
    if (!isRecord(payload)) return null;

    const textValue = payload['message'] ?? payload['text'] ?? payload['content'];
    if (typeof textValue !== 'string' || !textValue.trim()) return null;

    const authorValue = payload['senderName'] ?? payload['sender'] ?? payload['author'];
    const author = typeof authorValue === 'string' && authorValue.trim() ? authorValue.trim() : 'Participant';
    const idValue = payload['id'] ?? payload['_id'] ?? payload['messageId'];
    const timestampValue = payload['createdAt'] ?? payload['timestamp'] ?? payload['sentAt'];
    const isOwnValue = payload['own'] ?? payload['isOwn'] ?? payload['fromSelf'];

    return {
      id: typeof idValue === 'string' && idValue.trim() ? idValue : fallbackId,
      author,
      text: textValue.trim(),
      timeLabel: this.formatMessageTime(timestampValue),
      own: typeof isOwnValue === 'boolean' ? isOwnValue : author.toLowerCase() === 'you',
    };
  }

  private formatMessageTime(value: unknown): string {
    const date =
      value instanceof Date
        ? value
        : typeof value === 'string' || typeof value === 'number'
          ? new Date(value)
          : new Date();

    if (Number.isNaN(date.getTime())) {
      return this.formatMessageTime(new Date());
    }

    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  private showTransient(message: string, durationMs = 5000): void {
    this.clearTransientBanner();
    this.transientBanner = message;
    this.transientBannerTimer = setTimeout(() => {
      this.transientBannerTimer = null;
      this.transientBanner = null;
      this.cdr.markForCheck();
    }, durationMs);
    this.cdr.markForCheck();
  }

  private clearTransientBanner(): void {
    if (this.transientBannerTimer != null) {
      clearTimeout(this.transientBannerTimer);
      this.transientBannerTimer = null;
    }
    this.transientBanner = null;
  }

  private async handleSignalingError(err: unknown): Promise<void> {
    const code =
      typeof err === 'object' && err != null && 'code' in err
        ? String((err as { code?: string }).code)
        : '';
    const message =
      typeof err === 'object' && err != null && 'message' in err
        ? String((err as { message?: string }).message)
        : '';
    const isInvalidToken =
      code === 'INVALID_TOKEN' || message.toLowerCase().includes('invalid token');
    if (!isInvalidToken || this.retriedAfterInvalidToken) return;
    this.retriedAfterInvalidToken = true;

    const fresh = await firstValueFrom(this.auth.refreshAccessToken());
    if (!fresh?.trim()) return;

    for (const id of Array.from(this.pcs.keys())) {
      this.closePeer(id);
    }
    this.clearRemoteStreamTracks();
    this.signaling.disconnect();
    this.signaling.connect(fresh.trim());
    this.signaling.joinRoom(this.roomName, this.localDisplayName);
    this.attachRemote(this.remoteStream);
  }

  private teardownMediaAndConnections(): void {
    for (const peerId of Array.from(this.pcs.keys())) {
      this.closePeer(peerId);
    }
    this.clearRemoteStreamTracks();
    this.remoteHasVideo = false;

    if (this.localStream) {
      for (const t of this.localStream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }

    const lv = this.localVideoRef?.nativeElement;
    if (lv) lv.srcObject = null;
    const rv = this.remoteVideoRef?.nativeElement;
    if (rv) rv.srcObject = null;

    if (this.roomName) {
      try {
        this.signaling.leaveRoom(this.roomName);
      } catch {
        // ignore
      }
    }
    this.signaling.disconnect();
    this.chatSocket.disconnect();
    this.maybePatchAppointmentCompleted();
    this.cdr.markForCheck();
  }

  private isLikelyMongoAppointmentId(value: string): boolean {
    return /^[a-f\d]{24}$/i.test(value.trim());
  }

  /**
   * Local + remote labels from appointment call-participants (works for guests too).
   * Auth/JWT/guest query can override the local label.
   */
  private async resolveCallParticipantLabels(
    guestNameRaw = '',
    accessToken?: string,
  ): Promise<void> {
    const me = this.auth.getCurrentUser();
    const guestName = decodeURIComponent(String(guestNameRaw || '')).trim();
    const jwtName = displayNameFromJwt(accessToken);
    const authName =
      me?.name?.trim() ||
      [me?.firstName, me?.lastName].filter(Boolean).join(' ').trim() ||
      '';

    let clientName = '';
    let agentName = '';
    let agentUserId = '';

    if (this.isLikelyMongoAppointmentId(this.roomName)) {
      try {
        const participants = await firstValueFrom(
          this.appointmentsService.getCallParticipants(this.roomName).pipe(take(1)),
        );
        clientName = participants.clientName?.trim() || '';
        agentName = participants.agentName?.trim() || '';
        agentUserId = participants.agentUserId?.trim() || '';
      } catch {
        // Keep route-id fallback if the appointment lookup fails.
      }
    }

    const myId = me?._id?.trim() || userIdFromJwt(accessToken) || '';
    const iAmAgent = Boolean(myId && agentUserId && myId === agentUserId);

    if (iAmAgent) {
      this.localDisplayName = authName || jwtName || agentName || 'Agent';
      if (clientName) this.callRoomLabel = clientName;
    } else {
      this.localDisplayName =
        authName || jwtName || guestName || clientName || 'Guest';
      if (agentName) this.callRoomLabel = agentName;
    }

    this.cdr.markForCheck();
  }

  private applyRemoteDisplayName(displayName: string | undefined): void {
    const name = displayName?.trim();
    if (!name || name === 'You' || name === 'Guest') return;
    // Don't overwrite a resolved person name with a weaker placeholder.
    if (this.callRoomLabel && !this.isLikelyMongoAppointmentId(this.callRoomLabel) && name === 'Participant') {
      return;
    }
    this.callRoomLabel = name;
    this.cdr.markForCheck();
  }

  private patchAppointmentInProgressOnce(): void {
    if (
      this.inProgressPatchSent ||
      !this.auth.isLoggedIn() ||
      !this.isLikelyMongoAppointmentId(this.roomName)
    ) {
      return;
    }
    this.inProgressPatchSent = true;
    this.appointmentsService
      .updateAppointmentStatus(this.roomName, 'InProgress')
      .pipe(take(1))
      .subscribe({
        error: () => {
          this.inProgressPatchSent = false;
        },
      });
  }

  /**
   * Marks completed once both sides have disconnected from the call: we only PATCH when this user
   * ends the session after at least one other participant joined, and we have seen them leave
   * signaling (covers normal and near-simultaneous hang-ups).
   */
  private maybePatchAppointmentCompleted(): void {
    if (
      this.completedPatchSent ||
      !this.auth.isLoggedIn() ||
      !this.isLikelyMongoAppointmentId(this.roomName) ||
      !this.otherJoined ||
      !this.userEndedCall ||
      !this.peerAnotherLeftSignaling
    ) {
      return;
    }
    this.completedPatchSent = true;
    this.appointmentsService
      .updateAppointmentStatus(this.roomName, 'Completed')
      .pipe(take(1))
      .subscribe({
        error: () => {
          this.completedPatchSent = false;
        },
      });
  }

  private clearRemoteStreamTracks(): void {
    for (const t of [...this.remoteStream.getTracks()]) {
      try {
        this.remoteStream.removeTrack(t);
      } catch {
        // ignore
      }
    }
  }

  /** After remote left, restores "End call" when someone is in the room again. */
  private clearRemoteAloneUiState(): void {
    if (!this.remoteDisconnected) return;
    this.remoteDisconnected = false;
    if (this.statusText === REMOTE_LEFT_STATUS) {
      this.statusText = null;
    }
    this.cdr.markForCheck();
  }

  private flushPendingPeerJoins(): void {
    if (!this.peerId) return;
    while (this.pendingPeerJoinIds.length) {
      const id = this.pendingPeerJoinIds.shift();
      if (!id || id === this.peerId) continue;
      void this.ensurePeerConnection(id, this.shouldInitiateOffer(id));
    }
  }

  /**
   * Exactly one side creates the offer so both do not send simultaneous offers (SDP glare).
   * Tie-break: lower `peerId` string is the "caller".
   */
  private shouldInitiateOffer(remotePeerId: string): boolean {
    const mine = this.peerId;
    if (!mine || !remotePeerId || mine === remotePeerId) return false;
    return mine < remotePeerId;
  }

  private syncRemotePreview(): void {
    this.remoteHasVideo = this.remoteStream.getVideoTracks().some((t) => t.readyState === 'live');
    const el = this.remoteVideoRef?.nativeElement;
    if (el) {
      el.srcObject = this.remoteStream;
      void el.play().catch(() => undefined);
    }
    this.cdr.markForCheck();
  }

  private attachLocal(stream: MediaStream): void {
    const el = this.localVideoRef.nativeElement;
    el.srcObject = stream;
    el.muted = true;
    void el.play().catch(() => undefined);
  }

  private attachRemote(stream: MediaStream): void {
    const el = this.remoteVideoRef.nativeElement;
    el.srcObject = stream;
    el.muted = false;
    void el.play().catch(() => undefined);
    this.syncRemotePreview();
  }

  private createPeerConnection(peerId: string): RTCPeerConnection {
    // NOTE: For production reliability you should add TURN.
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      this.signaling.sendIceCandidate(this.roomName, peerId, ev.candidate.toJSON());
    };

    pc.ontrack = (ev) => {
      const track = ev.track;
      const exists = this.remoteStream.getTracks().some((t) => t.id === track.id);
      if (!exists) this.remoteStream.addTrack(track);
      track.addEventListener('ended', () => this.syncRemotePreview());
      track.addEventListener('unmute', () => this.syncRemotePreview());
      this.syncRemotePreview();
    };

    // Add local tracks.
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) {
        pc.addTrack(t, this.localStream);
      }
    }

    return pc;
  }

  private async ensurePeerConnection(peerId: string, makeOffer: boolean): Promise<void> {
    if (!peerId) return;
    if (this.pcs.has(peerId)) return;

    const pc = this.createPeerConnection(peerId);
    this.pcs.set(peerId, pc);

    if (makeOffer) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (pc.localDescription) {
        this.signaling.sendOffer(this.roomName, peerId, pc.localDescription);
      }
    }
  }

  private async onOffer(fromPeerId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    let pc = this.pcs.get(fromPeerId);
    if (!pc) {
      pc = this.createPeerConnection(fromPeerId);
      this.pcs.set(fromPeerId, pc);
    }

    try {
      if (pc.signalingState === 'have-local-offer') {
        try {
          await pc.setLocalDescription({ type: 'rollback' });
        } catch {
          this.closePeer(fromPeerId);
          pc = this.createPeerConnection(fromPeerId);
          this.pcs.set(fromPeerId, pc);
        }
      }
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc.localDescription) {
        this.signaling.sendAnswer(this.roomName, fromPeerId, pc.localDescription);
      }
    } catch {
      // glare or out-of-order SDP; peer may retry
    }
    this.cdr.markForCheck();
  }

  private async onAnswer(fromPeerId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const pc = this.pcs.get(fromPeerId);
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    } catch {
      // ignore
    }
    this.cdr.markForCheck();
  }

  private async onIceCandidate(fromPeerId: string, candidate: RTCIceCandidateInit): Promise<void> {
    const pc = this.pcs.get(fromPeerId);
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // ignore
    }
  }

  private closePeer(peerId: string): void {
    const pc = this.pcs.get(peerId);
    if (!pc) return;
    for (const r of pc.getReceivers()) {
      const t = r.track;
      if (t) {
        try {
          this.remoteStream.removeTrack(t);
        } catch {
          // ignore
        }
      }
    }
    try {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.close();
    } catch {
      // ignore
    }
    this.pcs.delete(peerId);
    this.syncRemotePreview();
  }
}

function decodeQueryTokenParam(raw: string): string {
  const t = raw?.trim();
  if (!t) return '';
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}

function decodeJwtPayload(token?: string | null): Record<string, unknown> | null {
  const raw = token?.trim();
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64);
    const parsed = JSON.parse(json) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function displayNameFromJwt(token?: string | null): string {
  const payload = decodeJwtPayload(token);
  if (!payload) return '';
  const name = payload['name'];
  if (typeof name === 'string' && name.trim()) return name.trim();
  return '';
}

function userIdFromJwt(token?: string | null): string {
  const payload = decodeJwtPayload(token);
  if (!payload) return '';
  const id = payload['userId'] ?? payload['id'] ?? payload['sub'];
  return typeof id === 'string' ? id.trim() : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

