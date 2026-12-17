import type { ChatSocketHandlers, OpenChatSocket } from "../../src/notifiers/chatSocket.ts";

/**
 * A WebSocket the test plays the far side of: what the bot sends lands in
 * `sent`, and `deliver` hands it a frame as the chat service would.
 */
export interface FakeChatSocket {
  url: string;
  sent: unknown[];
  closed: boolean;
  deliver(frame: unknown): void;
  /** The service hanging up. */
  hangUp(): void;
}

export function fakeSockets(): { open: OpenChatSocket; sockets: FakeChatSocket[]; next(): Promise<FakeChatSocket> } {
  const sockets: FakeChatSocket[] = [];
  const waiting: ((socket: FakeChatSocket) => void)[] = [];
  const open: OpenChatSocket = (url: string, handlers: ChatSocketHandlers) => {
    const fake: FakeChatSocket = {
      url,
      sent: [],
      closed: false,
      deliver: (frame) => handlers.onMessage(JSON.stringify(frame)),
      hangUp: () => {
        if (fake.closed) return;
        fake.closed = true;
        handlers.onClose();
      },
    };
    sockets.push(fake);
    waiting.shift()?.(fake);
    return {
      send: (data) => fake.sent.push(JSON.parse(data) as unknown),
      close: () => fake.hangUp(),
    };
  };
  return {
    open,
    sockets,
    next: () =>
      new Promise((resolve) => {
        const index = sockets.length;
        const ready = sockets[index];
        if (ready !== undefined) resolve(ready);
        else waiting.push(resolve);
      }),
  };
}
