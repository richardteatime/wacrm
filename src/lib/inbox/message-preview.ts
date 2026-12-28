/** Types with their own label in `Settings.browserNotifications.labels`. */
export type PreviewLabel =
  'image' | 'audio' | 'video' | 'document' | 'location' | 'template';

const PLACEHOLDER =
  /^\[(image|sticker|audio|video|document|location|template)(?::(.+))?\]$/;

/**
 * The last message of a chat, in the words of the app. A message without
 * text is stored as its type (`[audio]`, `[template:welcome]`), which is
 * what integrations read; people should not.
 */
export function messagePreview(
  stored: string | null | undefined,
  label: (type: PreviewLabel) => string
): string {
  const [, type, name] = PLACEHOLDER.exec(stored ?? '') ?? [];
  if (!type) return stored ?? '';
  const text = label(type === 'sticker' ? 'image' : (type as PreviewLabel));
  return name ? `${text} · ${name}` : text;
}
