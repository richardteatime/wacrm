import { describe, expect, it } from 'vitest';
import { messagePreview } from './message-preview';

const label = (type: string) => `<${type}>`;

describe('messagePreview', () => {
  it.each([
    ['[audio]', '<audio>'],
    ['[image]', '<image>'],
    ['[sticker]', '<image>'],
    ['[template:welcome_it]', '<template> · welcome_it'],
    ['[template]', '<template>'],
  ])('names a message without text: %s', (stored, shown) => {
    expect(messagePreview(stored, label)).toBe(shown);
  });

  it.each([
    'Hello',
    'see [audio]',
    '[audio] hi',
    '[contacts]',
    '[audio]\n[image]',
  ])('leaves what people wrote alone: %j', (stored) => {
    expect(messagePreview(stored, label)).toBe(stored);
  });

  it('is empty when nothing was written yet', () => {
    expect(messagePreview(null, label)).toBe('');
    expect(messagePreview(undefined, label)).toBe('');
  });
});
