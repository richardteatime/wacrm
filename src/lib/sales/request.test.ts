import { afterEach, expect, it, vi } from 'vitest';
import { RequestError, sendJson } from './request';

const answer = (response: Response) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

afterEach(() => vi.unstubAllGlobals());

it('gives back what the route answers', async () => {
  answer(Response.json({ id: 'a' }));
  await expect(sendJson('POST', '/api/offers', { a: 1 })).resolves.toEqual({
    id: 'a',
  });
  expect(fetch).toHaveBeenCalledWith(
    '/api/offers',
    expect.objectContaining({ method: 'POST', body: '{"a":1}' })
  );
});

it('has words to show only when the route has some', async () => {
  answer(Response.json({ error: 'Type in a price.' }, { status: 400 }));
  await expect(sendJson('DELETE', '/x')).rejects.toEqual(
    new RequestError('Type in a price.')
  );
  answer(new Response('<html>', { status: 502 }));
  const failure = await sendJson('DELETE', '/x').catch((err) => err);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(RequestError);
});
