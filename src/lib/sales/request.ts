/** One of our routes said no, and why. */
export class RequestError extends Error {}

/** What it answers, or an error: a `RequestError` has words to show. */
export async function sendJson<Reply = unknown>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown
): Promise<Reply> {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = await response.json().catch(() => null);
  if (response.ok) return reply as Reply;
  if (typeof reply?.error === 'string') throw new RequestError(reply.error);
  throw new Error(`${path}: ${response.status}`);
}
