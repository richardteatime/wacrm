import { describe, expect, it } from 'vitest';
import {
  callTime,
  dayName,
  localStamp,
  namesTime,
  pickTwo,
  sayTwoTimes,
} from './openings';

const ROME = 'Europe/Rome';
/** A Monday, ten past ten in Rome. */
const NOW = new Date('2026-12-28T09:10:00.000Z');
/** Rome is an hour ahead of UTC in winter. */
const rome = (day: number, time: string) =>
  new Date(`2026-12-${day}T${time}:00+01:00`).toISOString();

describe('namesTime', () => {
  it.each([
    ['ti aspettiamo domani alle 12:30.', '12:30'],
    ['12.30 va benissimo', '12:30'],
    ['alle 9:00', '09:00'],
    ['alle ore 09:00', '09:00'],
    ['Fissata domani alle 15.', '15:00'],
    ['alle ore 9, ciao', '09:00'],
  ])('finds the time in «%s»', (text, time) => {
    expect(namesTime(text, `2026-12-29 ${time}`)).toBe(true);
  });

  it.each([
    ['ti scrive un collega', '12:30'],
    ['alle 12:00', '12:30'],
    ['alle 15:30', '15:00'],
    ['un sito da 1500 euro in 15 giorni', '15:00'],
    ['alle 19:00', '09:00'],
    ['alle 9:005', '09:00'],
  ])('does not find it in «%s»', (text, time) => {
    expect(namesTime(text, `2026-12-29 ${time}`)).toBe(false);
  });
});

describe('pickTwo', () => {
  it('offers the first lunch break and the first evening', () => {
    const openings = [
      rome(28, '11:00'),
      rome(28, '15:00'),
      rome(28, '18:30'),
      rome(28, '19:00'),
      rome(29, '09:00'),
      rome(29, '12:30'),
      rome(29, '13:00'),
    ];
    expect(pickTwo(openings, NOW, ROME)).toEqual([
      rome(28, '18:30'),
      rome(29, '12:30'),
    ]);
  });

  it('leaves out what is about to start', () => {
    const now = new Date(rome(28, '12:00'));
    const openings = [
      rome(28, '12:30'),
      rome(28, '13:30'),
      rome(28, '18:00'),
      rome(29, '12:30'),
    ];
    expect(pickTwo(openings, now, ROME)).toEqual([
      rome(28, '18:00'),
      rome(29, '12:30'),
    ]);
  });

  it('takes the next free ones, not back to back, in office hours', () => {
    const openings = [
      rome(29, '09:00'),
      rome(29, '09:30'),
      rome(29, '10:00'),
      rome(29, '11:00'),
      rome(30, '09:00'),
    ];
    expect(pickTwo(openings, NOW, ROME)).toEqual([
      rome(29, '09:00'),
      rome(29, '11:00'),
    ]);
  });

  it('completes a single good time with another one', () => {
    const openings = [rome(28, '15:00'), rome(29, '13:00')];
    expect(pickTwo(openings, NOW, ROME)).toEqual(openings);
  });

  it('gives up when there are not two', () => {
    expect(pickTwo([], NOW, ROME)).toEqual([]);
    expect(pickTwo([rome(29, '12:30')], NOW, ROME)).toEqual([]);
    expect(pickTwo([rome(29, '12:30'), rome(29, '13:00')], NOW, ROME)).toEqual(
      []
    );
  });
});

describe('sayTwoTimes', () => {
  it('sounds like a person', () => {
    const say = (openings: string[], language = 'it') =>
      sayTwoTimes(openings, NOW, ROME, language);
    expect(say([rome(28, '18:00'), rome(29, '12:30')])).toBe(
      'oggi alle 18:00 oppure domani alle 12:30'
    );
    expect(say([rome(29, '12:30'), rome(29, '18:00')])).toBe(
      'domani alle 12:30 oppure alle 18:00'
    );
    expect(say([rome(31, '09:00'), rome(31, '11:00')])).toBe(
      'giovedì alle 9:00 oppure alle 11:00'
    );
    expect(say([rome(28, '18:00'), rome(29, '12:30')], 'en_US')).toBe(
      'today at 18:00 or tomorrow at 12:30'
    );
    expect(say([rome(28, '18:00'), rome(29, '12:30')], 'pt_BR')).toBe(
      'hoje às 18:00 ou amanhã às 12:30'
    );
    expect(say([rome(28, '18:00'), rome(30, '12:30')], 'es')).toBe(
      'hoy a las 18:00 o el miércoles a las 12:30'
    );
    expect(say([rome(28, '18:00'), rome(29, '12:30')], 'fr')).toBe(
      'today at 18:00 or tomorrow at 12:30'
    );
  });

  it('still says something without a calendar', () => {
    expect(sayTwoTimes([], NOW, ROME, 'it')).toBe(
      'in pausa pranzo o verso sera'
    );
  });
});

describe('local days and hours', () => {
  it('are those of the account', () => {
    const start = '2026-12-28T23:30:00.000Z';
    expect(localStamp(start, ROME)).toBe('2026-12-29 00:30');
    expect(localStamp(start, 'America/New_York')).toBe('2026-12-28 18:30');
    expect(dayName(start, NOW, ROME)).toBe('domani');
    expect(dayName(start, NOW, 'America/New_York')).toBe('oggi');
    expect(callTime(start, ROME)).toBe('Tue, Dec 29, 12:30 AM');
  });
});
