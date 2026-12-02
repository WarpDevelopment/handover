export interface SendQueue {
  push(task: () => Promise<void> | void): void;
  whenIdle(): Promise<void>;
}
export function createSendQueue(onError: (error: unknown) => void): SendQueue;

export interface MuteSource {
  readonly muted: boolean;
  addEventListener(type: "mute" | "unmute", listener: () => void): void;
}
export function watchTrackMute(track: MuteSource, onChange: (muted: boolean) => void): void;

export interface TrackOwner {
  getTracks(): { stop(): void }[];
}
export function openGuarded<S extends TrackOwner>(options: {
  open: () => Promise<S>;
  isCurrent: () => boolean;
  onReady: (stream: S) => void;
  onError: (error: unknown) => void;
}): Promise<void>;
