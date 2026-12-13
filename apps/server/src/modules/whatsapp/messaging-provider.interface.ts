/**
 * MessagingProvider – swap Baileys for official Cloud API without touching the rest of the codebase.
 */
export interface MessagingProvider {
  readonly name: string;
  readonly isConnected: boolean;
  /** Returns a data-URL QR string to scan, or null if already authenticated */
  getQrDataUrl(): Promise<string | null>;
  sendText(mobile: string, text: string): Promise<void>;
  disconnect(): Promise<void>;
}
