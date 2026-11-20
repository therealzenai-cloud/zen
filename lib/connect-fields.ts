/**
 * Friendly labels for the paste-a-key connect forms (ConnectFlow, ConnectFlowG).
 * The form still posts env var names; this only changes what the operator reads.
 */
const FIELDS: Record<string, { label: string; secret: boolean; hint?: string }> = {
  INBOX_1_USER: { label: 'Gmail address', secret: false },
  INBOX_1_PASS: { label: 'Gmail app password', secret: true, hint: 'Google Account → Security → 2-Step Verification → App passwords' },
  GEMINI_API_KEY: { label: 'Gemini API key', secret: true, hint: 'Free: aistudio.google.com → Get API key' },
  ZERNIO_API_KEY: { label: 'Zernio API key', secret: true, hint: 'Posts to Instagram, TikTok, X, LinkedIn, YouTube and more from one key' },
};

export function connectField(envVar: string): { label: string; secret: boolean; hint?: string } {
  return FIELDS[envVar] ?? { label: envVar, secret: true };
}

/** Values a connect flow fills in for the operator (Gmail's IMAP host; SMTP is derived from it). */
export const CONNECT_DEFAULTS: Record<string, Record<string, string>> = {
  gmail: { INBOX_1_HOST: 'imap.gmail.com' },
};
