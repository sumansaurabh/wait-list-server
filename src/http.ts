import { HTTPException } from 'hono/http-exception';
import { fail } from './validation';

export async function readJSON(request: Request): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new HTTPException(415, { message: 'Use application/json' });
  const max = 16_384;
  if (Number(request.headers.get('Content-Length')) > max) throw new HTTPException(413, { message: 'Payload exceeds 16 KiB' });
  const reader = request.body?.getReader();
  if (!reader) return fail('JSON body required');
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) { await reader.cancel(); throw new HTTPException(413, { message: 'Payload exceeds 16 KiB' }); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)); }
  catch { return fail('Invalid JSON'); }
}
