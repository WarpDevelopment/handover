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
