export * from './automerge';
export * from './card';
export * from './card-mutations';
export * from './todo';

/** Largest WebSocket sync frame accepted, in bytes. */
export const MAX_FRAME_BYTES = 128 * 1024;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export type ApiErrorCode = 'bad_request' | 'conflict' | 'not_found' | 'unauthorized';

export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}

export type Frame = { kind: 'sync' | 'reset' | 'cards'; docId: string; data: Uint8Array };

export function encodeFrame(kind: Frame['kind'], docId: string, data?: Uint8Array): Uint8Array {
  const prefix = `${kind}:${docId}\n`;
  const out = new Uint8Array(prefix.length + (data?.length ?? 0));
  for (let i = 0; i < prefix.length; i++) out[i] = prefix.charCodeAt(i);
  if (data) out.set(data, prefix.length);
  return out;
}

export function decodeFrame(bytes: Uint8Array): Frame | null {
  const nl = bytes.indexOf(10);
  if (nl < 5 || nl > 64 || bytes.byteLength > MAX_FRAME_BYTES) return null;
  const header = String.fromCharCode(...bytes.subarray(0, nl));
  const sep = header.indexOf(':');
  const kind = header.slice(0, sep);
  if (kind !== 'sync' && kind !== 'reset' && kind !== 'cards') return null;
  return { kind, docId: header.slice(sep + 1), data: bytes.subarray(nl + 1) };
}
