/**
 * WebSocket client with auto-reconnect.
 * On reconnect, components should refetch their data (the server may have changed state).
 */

type Handler = (data: unknown) => void;

class WsClient {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = true;
  private _connected = false;
  private connectionHandlers: Set<(connected: boolean) => void> = new Set();

  get connected(): boolean { return this._connected; }

  connect(): void {
    if (this.ws?.readyState === WebSocket.OPEN) return;

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${location.host}/ws`;

    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      this._connected = true;
      this.connectionHandlers.forEach((h) => h(true));
      if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    };

    this.ws.onmessage = (e: MessageEvent<string>) => {
      try {
        const { event, data } = JSON.parse(e.data) as { event: string; data: unknown };
        this.handlers.get(event)?.forEach((h) => h(data));
        // wildcard handlers
        this.handlers.get('*')?.forEach((h) => h({ event, data }));
      } catch { /* ignore malformed */ }
    };

    this.ws.onclose = () => {
      this._connected = false;
      this.connectionHandlers.forEach((h) => h(false));
      if (this.shouldReconnect) {
        this.reconnectTimer = setTimeout(() => this.connect(), 3000);
      }
    };

    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.ws?.close();
  }

  on(event: string, handler: Handler): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
    return () => this.handlers.get(event)?.delete(handler);
  }

  onConnection(handler: (connected: boolean) => void): () => void {
    this.connectionHandlers.add(handler);
    return () => this.connectionHandlers.delete(handler);
  }
}

export const wsClient = new WsClient();
