import { describe, expect, it } from 'vitest';
import { MAX_CALLS, readPackage } from './packages';
import { aPackage } from './testing/samples';

const read = (content: object, over: object = {}) =>
  readPackage({ content, price_cents: 150_000, ...over });

describe('readPackage', () => {
  it('keeps a package as it is', () => {
    expect(read(aPackage())).toEqual({
      content: aPackage(),
      price_cents: 150_000,
      is_active: true,
    });
    expect(read(aPackage(), { is_active: false }).is_active).toBe(false);
  });

  it('needs no more than a name and a price', () => {
    expect(read({ name: 'Advice' }).content).toMatchObject({
      name: 'Advice',
      delivery_days: null,
      support_days: null,
      accesses: [],
      calls: [],
    });
  });

  it.each([
    ['packageName', { name: ' ' }, {}],
    ['price', { name: 'Shop' }, { price_cents: 10.5 }],
    ['price', { name: 'Shop' }, { price_cents: '1500' }],
    ['days', { name: 'Shop', delivery_days: 0 }, {}],
    ['days', { name: 'Shop', support_days: 731 }, {}],
    ['callTitle', { name: 'Shop', calls: [{ title: '', days: 1 }] }, {}],
    ['callDays', { name: 'Shop', calls: [{ title: 'Start' }] }, {}],
    ['tooManyCalls', { name: 'Shop', calls: Array(MAX_CALLS + 1) }, {}],
  ])('says that it is about the %s', (key, content, over) => {
    expect(() => read(content, over)).toThrow(expect.objectContaining({ key }));
  });

  it('counts from the delivery a call that does not say', () => {
    const calls = [{ title: 'Start', days: 0, anchor: 'whenever' }];
    expect(read({ name: 'Shop', calls }).content.calls[0]).toMatchObject({
      anchor: 'delivery',
      agenda: '',
    });
  });
});
