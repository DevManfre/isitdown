/**
 * What the Slack and Discord chatops transports share — roadmap 7.10.
 *
 * Both dial out over a WebSocket rather than taking a request in, for the
 * reason the Telegram bot long-polls: an IsItDown on somebody's NAS has no port
 * forwarded, and a chat command must not be the thing that changes that.
 */

/**
 * The few things a transport does with a socket, so a test can hand it a fake
 * one and drive a whole conversation without a network.
 */
export interface ChatSocket {
  send(data: string): void;
  close(): void;
}

export interface ChatSocketHandlers {
  onMessage(data: string): void;
  /** Called once, whichever side ended the connection. */
  onClose(): void;
}

export type OpenChatSocket = (url: string, handlers: ChatSocketHandlers) => ChatSocket;

/** Node's own WebSocket (global since 22): no dependency for two clients this small. */
export const openWebSocket: OpenChatSocket = (url, handlers) => {
  const socket = new WebSocket(url);
  let closed = false;
  const closeOnce = (): void => {
    if (closed) return;
    closed = true;
    handlers.onClose();
  };
  socket.addEventListener("message", (event) => {
    handlers.onMessage(typeof event.data === "string" ? event.data : String(event.data));
  });
  socket.addEventListener("close", closeOnce);
  socket.addEventListener("error", () => {
    socket.close();
    closeOnce();
  });
  return {
    // A send on a socket still connecting would throw: what is lost there is a
    // heartbeat or an ack the next connection repeats anyway.
    send: (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    close: () => socket.close(),
  };
};

/**
 * What somebody typed after the app's one slash command, as the command
 * language reads it.
 *
 * Slack and Discord each register commands per workspace, and `/status` and
 * `/mute` are Slack's own — so both apps get one command (`/isitdown`) and
 * what follows it is the Telegram command without its slash. A leading slash
 * typed anyway is kept, and nothing at all asks for the help.
 */
export function toCommandText(text: string | undefined): string {
  const trimmed = (text ?? "").trim();
  if (trimmed === "") return "/help";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Comma-separated ids from one environment variable, blanks dropped. */
export function idList(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(",").map((id) => id.trim()).filter((id) => id !== ""))];
}

/** A pause that never keeps the process alive on its own. */
export const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms).unref());
