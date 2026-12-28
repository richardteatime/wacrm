'use client';

import {
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Trash2,
  Upload,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MATERIAL_LIMITS, type Material } from '@/lib/ai/lead-agent/materials';
import { basenameFromUrl } from '@/lib/media/filename';
import {
  MEDIA_MAX_BYTES_BY_KIND,
  uploadAccountMedia,
} from '@/lib/storage/upload-media';
import {
  isMediaHeaderKind,
  MEDIA_HEADER_SPECS,
} from '@/lib/whatsapp/media-header-types';

export const MATERIAL_ICON: Record<Material['kind'], LucideIcon> = {
  link: Link2,
  image: ImageIcon,
  video: Video,
  document: FileText,
};

/** What WhatsApp takes. The type of a file decides how it is sent. */
const FILE_KINDS = Object.keys(MEDIA_HEADER_SPECS).filter(isMediaHeaderKind);
const ACCEPT = FILE_KINDS.flatMap(
  (kind) => MEDIA_HEADER_SPECS[kind].mimeTypes
).join(',');

/** Links and files the lead agent sends by itself, and when. */
export function LeadMaterials({
  materials,
  onChange,
  disabled,
}: {
  materials: Material[];
  onChange: Dispatch<SetStateAction<Material[]>>;
  disabled: boolean;
}) {
  const t = useTranslations('Settings.aiConfig.materials');
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  // By function: while a file uploads, the others can be edited.
  const add = (material: Pick<Material, 'kind' | 'title' | 'url'>) =>
    onChange((all) => [...all, { ...material, when: '' }]);

  const upload = async (file: File) => {
    const kind = FILE_KINDS.find((kind) =>
      MEDIA_HEADER_SPECS[kind].mimeTypes.includes(file.type)
    );
    if (!kind) return void toast.error(t('wrongType'));
    const maxBytes = MEDIA_MAX_BYTES_BY_KIND[kind];
    if (file.size > maxBytes) {
      return void toast.error(t('tooLarge', { max: maxBytes / 1024 / 1024 }));
    }
    setUploading(true);
    try {
      const { mediaUrl } = await uploadAccountMedia('flow-media', file);
      const title = file.name
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, MATERIAL_LIMITS.title);
      add({ kind, title, url: mediaUrl });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('uploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {materials.map((material, i) => (
          <MaterialFields
            key={i}
            n={i + 1}
            material={material}
            disabled={disabled}
            onChange={(patch) =>
              onChange((all) =>
                all.map((other, j) =>
                  j === i ? { ...other, ...patch } : other
                )
              )
            }
            onRemove={() => onChange((all) => all.filter((_, j) => j !== i))}
          />
        ))}
        {materials.length < MATERIAL_LIMITS.max && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => add({ kind: 'link', title: '', url: '' })}
              disabled={disabled}
            >
              <Link2 className="size-4" />
              {t('addLink')}
            </Button>
            <Button
              variant="outline"
              onClick={() => picker.current?.click()}
              disabled={disabled || uploading}
              aria-busy={uploading || undefined}
            >
              {uploading ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              {t(uploading ? 'uploading' : 'addFile')}
            </Button>
            <input
              ref={picker}
              type="file"
              accept={ACCEPT}
              aria-label={t('addFile')}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
                // The same file can be picked again.
                e.target.value = '';
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MaterialFields({
  n,
  material,
  disabled,
  onChange,
  onRemove,
}: {
  n: number;
  material: Material;
  disabled: boolean;
  onChange: (patch: Partial<Material>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const t = useTranslations('Settings.aiConfig.materials');
  const { kind, title, when, url } = material;
  const Icon = MATERIAL_ICON[kind];
  return (
    <fieldset className="border-border space-y-4 rounded-md border p-3">
      <legend className="sr-only">{t('item', { n })}</legend>
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor={`${id}-title`}>{t('name')}</Label>
            <Input
              id={`${id}-title`}
              value={title}
              maxLength={MATERIAL_LIMITS.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder={t('namePlaceholder')}
              disabled={disabled}
            />
          </div>
          <div className="min-w-0 space-y-2">
            {kind === 'link' ? (
              <>
                <Label htmlFor={`${id}-url`}>{t('kindLink')}</Label>
                <Input
                  id={`${id}-url`}
                  type="url"
                  inputMode="url"
                  value={url}
                  onChange={(e) => onChange({ url: e.target.value })}
                  placeholder="https://"
                  disabled={disabled}
                />
              </>
            ) : (
              <>
                <p className="text-sm leading-none font-medium">
                  {t(KIND_KEY[kind])}
                </p>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary flex h-8 items-center gap-2 text-sm underline-offset-4 hover:underline"
                >
                  <Icon aria-hidden className="size-4 shrink-0" />
                  <span className="truncate">
                    {basenameFromUrl(url) || t('open')}
                  </span>
                </a>
              </>
            )}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onRemove}
          disabled={disabled}
          aria-label={t('remove', { n })}
          title={t('remove', { n })}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-when`}>{t('when')}</Label>
        <Textarea
          id={`${id}-when`}
          value={when}
          maxLength={MATERIAL_LIMITS.when}
          onChange={(e) => onChange({ when: e.target.value })}
          placeholder={t('whenPlaceholder')}
          rows={2}
          disabled={disabled}
        />
      </div>
    </fieldset>
  );
}

const KIND_KEY = {
  image: 'kindImage',
  video: 'kindVideo',
  document: 'kindDocument',
} as const;
