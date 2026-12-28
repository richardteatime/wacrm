'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Loader2, Sparkles, CheckCircle2, Trash2, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { canEditSettings } from '@/lib/auth/roles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsPanelHead } from './settings-panel-head';
import { AiKnowledgeCard } from './ai-knowledge';
import { LeadFollowUps } from './lead-follow-ups';
import { LeadMaterials } from './lead-materials';
import { LeadMissedCalls } from './lead-missed-calls';
import type { FollowUpStep } from '@/lib/ai/lead-agent/follow-up-steps';
import type { Material } from '@/lib/ai/lead-agent/materials';
import type { SavedTemplate } from '@/lib/ai/lead-agent/saved-template';
import {
  AI_PROVIDER_DEFAULT_MODEL,
  TRANSCRIPTION_DEFAULT_MODEL,
  transcriptionService,
} from '@/lib/ai/defaults';
import type { AiProvider } from '@/lib/ai/types';
import type { AccountMember } from '@/types';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { useTranslations } from 'next-intl';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';

const MASKED_KEY = '••••••••••••••••';

// Radix Select can't use an empty-string item value, so the "leave
// unassigned" choice gets a sentinel that maps to null in the payload.
const HANDOFF_QUEUE = '__queue__';
const NO_STAGE = '__none__';

type ReplyMode = 'answer' | 'qualify';

/** A conversation takes more messages than an answer. */
const QUALIFY_MAX_REPLIES = 12;

const PROVIDER_LABEL: Record<Exclude<AiProvider, 'openai_compatible'>, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
};

const KEY_PLACEHOLDER: Record<AiProvider, string> = {
  openai: 'sk-...',
  anthropic: 'sk-ant-...',
  openai_compatible: '',
};

export function AiConfig() {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const t = useTranslations('Settings.aiConfig');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('openai');
  const [model, setModel] = useState(AI_PROVIDER_DEFAULT_MODEL.openai);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [embeddingsKey, setEmbeddingsKey] = useState('');
  const [embeddingsKeyEdited, setEmbeddingsKeyEdited] = useState(false);
  const [hasStoredEmbeddingsKey, setHasStoredEmbeddingsKey] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [isActive, setIsActive] = useState(false);
  const [transcribe, setTranscribe] = useState(false);
  const [transcriptionModel, setTranscriptionModel] = useState('');
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [maxPerConversation, setMaxPerConversation] = useState(3);
  const maxByModeRef = useRef<Partial<Record<ReplyMode, number>>>({});
  // Empty string = leave unassigned (shared queue).
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [replyMode, setReplyMode] = useState<ReplyMode>('answer');
  const [criteria, setCriteria] = useState('');
  // Empty string = don't create deals.
  const [qualifiedStageId, setQualifiedStageId] = useState('');
  const [stages, setStages] = useState<{ id: string; label: string }[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [nudgeHours, setNudgeHours] = useState<number[]>([]);
  const [followUps, setFollowUps] = useState<FollowUpStep[]>([]);
  const [missedCallTemplate, setMissedCallTemplate] =
    useState<SavedTemplate | null>(null);

  // Guard keyed on the account (not a bare boolean) so an in-place
  // account switch — ownership transfer, multi-account membership —
  // refetches instead of showing the previous account's config. Mirrors
  // the loadedAccountIdRef pattern in whatsapp-config.tsx.
  const loadedAccountIdRef = useRef<string | null>(null);

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/config');
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      if (data.configured) {
        setConfigured(true);
        setProvider(data.provider);
        setModel(data.model);
        setBaseUrl(data.base_url ?? '');
        setSystemPrompt(data.system_prompt ?? '');
        setIsActive(data.is_active);
        setTranscribe(Boolean(data.transcription_model));
        setTranscriptionModel(data.transcription_model ?? '');
        setAutoReplyEnabled(data.auto_reply_enabled);
        setMaxPerConversation(data.auto_reply_max_per_conversation ?? 3);
        maxByModeRef.current = {};
        setHandoffAgentId(data.handoff_agent_id ?? '');
        setReplyMode(data.auto_reply_mode ?? 'answer');
        setCriteria(data.qualify_criteria ?? '');
        setQualifiedStageId(data.qualified_stage_id ?? '');
        setMaterials(data.materials ?? []);
        setNudgeHours(data.nudge_hours ?? []);
        setFollowUps(data.followup_steps ?? []);
        setMissedCallTemplate(data.missed_call_template ?? null);
        setHasStoredKey(Boolean(data.has_key));
        setApiKey(data.has_key ? MASKED_KEY : '');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(Boolean(data.has_embeddings_key));
        setEmbeddingsKey(data.has_embeddings_key ? MASKED_KEY : '');
        setEmbeddingsKeyEdited(false);
      }
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchConfig();
    // Members populate the handoff-target picker. Best-effort — on an
    // older deployment without the endpoint the picker just shows the
    // queue option.
    void fetchAccountMembers().then(setMembers);
    void fetchStages(accountId).then(setStages);
  }, [accountId, fetchConfig]);

  // Qualifying takes more messages than answering, so each mode keeps its
  // own cap while the form is open.
  const handleModeChange = (next: ReplyMode) => {
    if (next === replyMode) return;
    maxByModeRef.current[replyMode] = maxPerConversation;
    setReplyMode(next);
    setMaxPerConversation(
      maxByModeRef.current[next] ??
        (next === 'qualify'
          ? Math.max(maxPerConversation, QUALIFY_MAX_REPLIES)
          : maxPerConversation),
    );
  };

  // Swap the model default when the provider changes, unless the user
  // typed a custom model.
  const handleProviderChange = (next: AiProvider) => {
    setProvider(next);
    const isDefaultModel =
      model === AI_PROVIDER_DEFAULT_MODEL.openai ||
      model === AI_PROVIDER_DEFAULT_MODEL.anthropic ||
      model === AI_PROVIDER_DEFAULT_MODEL.openai_compatible ||
      model.trim() === '';
    if (isDefaultModel) setModel(next === 'openai_compatible' ? '' : AI_PROVIDER_DEFAULT_MODEL[next]);
  };

  const keyPayload = () => (keyEdited ? apiKey.trim() : undefined);

  // undefined = leave unchanged; '' typed = null (clear); text = set.
  const embeddingsKeyPayload = () =>
    embeddingsKeyEdited ? embeddingsKey.trim() || null : undefined;

  const hasEmbeddingsKey = embeddingsKeyEdited
    ? embeddingsKey.trim().length > 0
    : hasStoredEmbeddingsKey;
  const transcriber = transcriptionService(provider, hasEmbeddingsKey);

  const handleTranscribeChange = (on: boolean) => {
    setTranscribe(on);
    if (on && !transcriptionModel && transcriber !== 'openai_compatible') {
      setTranscriptionModel(TRANSCRIPTION_DEFAULT_MODEL);
    }
  };

  const buildBody = () => ({
    provider,
    model: model.trim(),
    base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
    api_key: keyPayload(),
    embeddings_api_key: embeddingsKeyPayload(),
    transcription_model: transcribe ? transcriptionModel.trim() : null,
    system_prompt: systemPrompt.trim() || null,
    is_active: isActive,
    auto_reply_enabled: autoReplyEnabled,
    auto_reply_max_per_conversation: maxPerConversation,
    handoff_agent_id: handoffAgentId || null,
    auto_reply_mode: replyMode,
    qualify_criteria: criteria.trim() || null,
    qualified_stage_id: qualifiedStageId || null,
    // Left alone in the other mode, where nobody could see what is wrong.
    materials: replyMode === 'qualify' ? materials : undefined,
    nudge_hours: replyMode === 'qualify' ? nudgeHours : undefined,
    followup_steps: replyMode === 'qualify' ? followUps : undefined,
    missed_call_template:
      replyMode === 'qualify' ? missedCallTemplate : undefined,
  });

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: model.trim(),
          base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
          api_key: keyPayload(),
        }),
      });
      const data = await res.json();
      if (res.ok) toast.success(t('testSuccess'));
      else toast.error(data.error ?? t('testRejected'));
    } catch {
      toast.error(t('testNetworkError'));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!model.trim()) {
      toast.error(t('missingModel'));
      return;
    }
    if (provider === 'openai_compatible' && !baseUrl.trim()) {
      toast.error(t('missingBaseUrl'));
      return;
    }
    if (!configured && !keyEdited) {
      toast.error(t('missingApiKey'));
      return;
    }
    if (replyMode === 'qualify' && !systemPrompt.trim()) {
      toast.error(t('missingBusinessContext'));
      return;
    }
    if (transcribe && !transcriptionModel.trim()) {
      toast.error(t('missingTranscriptionModel'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildBody()),
      });
      const data = await res.json();
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('saveSuccess'));
        await fetchConfig();
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    try {
      const res = await fetch('/api/ai/config', { method: 'DELETE' });
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('removeSuccess'));
        setConfigured(false);
        setBaseUrl('');
        setHasStoredKey(false);
        setApiKey('');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(false);
        setEmbeddingsKey('');
        setEmbeddingsKeyEdited(false);
        setIsActive(false);
        setTranscribe(false);
        setTranscriptionModel('');
        setAutoReplyEnabled(false);
        setSystemPrompt('');
        setHandoffAgentId('');
        setReplyMode('answer');
        setCriteria('');
        setQualifiedStageId('');
        setMaterials([]);
        setNudgeHours([]);
        setFollowUps([]);
      } else {
        const data = await res.json();
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    } finally {
      setRemoving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('loading')}
      </div>
    );
  }

  const disabled = !canEdit || saving;

  return (
    <div>
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
      />

      {!canEdit && (
        <p className="mb-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('adminOnlyConfig')}
        </p>
      )}

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" /> {t('providerAndKey')}
            </CardTitle>
            <CardDescription>
              {t('encryptionNotice')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t('provider')}</Label>
                <Select
                  value={provider}
                  onValueChange={(v) => handleProviderChange(v as AiProvider)}
                  disabled={disabled}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai">{PROVIDER_LABEL.openai}</SelectItem>
                    <SelectItem value="anthropic">
                      {PROVIDER_LABEL.anthropic}
                    </SelectItem>
                    <SelectItem value="openai_compatible">
                      {t('providerOpenAiCompatible')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="ai-model">{t('model')}</Label>
                <Input
                  id="ai-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={AI_PROVIDER_DEFAULT_MODEL[provider]}
                  disabled={disabled}
                />
              </div>

              {provider === 'openai_compatible' && (
                <div className="space-y-2">
                  <Label htmlFor="ai-base-url">{t('baseUrl')}</Label>
                  <Input
                    id="ai-base-url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">{t('baseUrlHint')}</p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-key">{t('apiKey')}</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    id="ai-key"
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setKeyEdited(true);
                    }}
                    onFocus={() => {
                      if (!keyEdited && hasStoredKey) {
                        setApiKey('');
                        setKeyEdited(true);
                      }
                    }}
                    placeholder={KEY_PLACEHOLDER[provider]}
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    tabIndex={-1}
                  >
                    {showKey ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <Button
                  variant="outline"
                  onClick={handleTest}
                  disabled={disabled || testing}
                >
                  {testing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                  )}
                  {t('testKey')}
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-embeddings-key">
                {t('embeddingsKey')}{' '}
                <span className="font-normal text-muted-foreground">
                  {t('optionalSemanticSearch')}
                </span>
              </Label>
              <Input
                id="ai-embeddings-key"
                type="password"
                value={embeddingsKey}
                onChange={(e) => {
                  setEmbeddingsKey(e.target.value);
                  setEmbeddingsKeyEdited(true);
                }}
                onFocus={() => {
                  if (!embeddingsKeyEdited && hasStoredEmbeddingsKey) {
                    setEmbeddingsKey('');
                    setEmbeddingsKeyEdited(true);
                  }
                }}
                placeholder="sk-... (OpenAI)"
                disabled={disabled}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                {t('embeddingsHint', {
                  sameKeyText: provider === 'openai' ? t('sameKeyText') : '',
                })}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('behaviour')}</CardTitle>
            <CardDescription>
              {t('behaviourDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ai-prompt">{t('businessContext')}</Label>
              <Textarea
                id="ai-prompt"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder={t('promptPlaceholder')}
                rows={5}
                disabled={disabled}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('enableAssistant')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('enableAssistantDesc')}
                </p>
              </div>
              <Switch
                checked={isActive}
                onCheckedChange={setIsActive}
                disabled={disabled}
              />
            </div>

            <div className="space-y-3 rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p
                    id="ai-transcribe"
                    className="text-sm font-medium text-foreground"
                  >
                    {t('transcribe')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('transcribeDesc')}
                  </p>
                </div>
                <Switch
                  aria-labelledby="ai-transcribe"
                  checked={transcribe}
                  onCheckedChange={handleTranscribeChange}
                  disabled={disabled || !isActive}
                />
              </div>
              {transcribe && (
                <div className="space-y-2">
                  <Label htmlFor="ai-transcription-model">
                    {t('transcriptionModel')}
                  </Label>
                  <Input
                    id="ai-transcription-model"
                    value={transcriptionModel}
                    onChange={(e) => setTranscriptionModel(e.target.value)}
                    placeholder={
                      transcriber === 'openai_compatible'
                        ? 'whisper-large-v3-turbo'
                        : TRANSCRIPTION_DEFAULT_MODEL
                    }
                    aria-describedby="ai-transcription-hint"
                    disabled={disabled || !isActive}
                  />
                  <p
                    id="ai-transcription-hint"
                    className={
                      transcriber
                        ? 'text-xs text-muted-foreground'
                        : 'text-xs text-destructive'
                    }
                  >
                    {t(
                      transcriber === null
                        ? 'transcriptionNeedsKey'
                        : transcriber === 'openai_compatible'
                          ? 'transcriptionByProvider'
                          : provider === 'openai'
                            ? 'transcriptionByOpenAi'
                            : 'transcriptionByExtraKey',
                    )}
                  </p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('autoReply')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('autoReplyDesc')}
                </p>
              </div>
              <Switch
                checked={autoReplyEnabled}
                onCheckedChange={setAutoReplyEnabled}
                disabled={disabled || !isActive}
              />
            </div>

            <div className="space-y-2">
              <Label id="ai-mode">{t('replyMode')}</Label>
              <RadioGroup
                aria-labelledby="ai-mode"
                value={replyMode}
                onValueChange={(v) => handleModeChange(v as ReplyMode)}
                disabled={disabled || !autoReplyEnabled}
                className="sm:grid-cols-2"
              >
                <ModeOption value="answer" title={t('modeAnswer')}>
                  {t('modeAnswerDesc')}
                </ModeOption>
                <ModeOption value="qualify" title={t('modeQualify')}>
                  {t('modeQualifyDesc')}
                </ModeOption>
              </RadioGroup>
            </div>

            {replyMode === 'qualify' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="ai-criteria">{t('qualifyCriteria')}</Label>
                  <Textarea
                    id="ai-criteria"
                    value={criteria}
                    onChange={(e) => setCriteria(e.target.value)}
                    placeholder={t('qualifyCriteriaPlaceholder')}
                    rows={3}
                    disabled={disabled || !autoReplyEnabled}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ai-stage">{t('qualifiedStage')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('qualifiedStageDesc')}
                  </p>
                  <Select
                    value={qualifiedStageId || NO_STAGE}
                    onValueChange={(v) =>
                      setQualifiedStageId(!v || v === NO_STAGE ? '' : v)
                    }
                    disabled={disabled || !autoReplyEnabled}
                  >
                    <SelectTrigger id="ai-stage">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_STAGE}>
                        {t('qualifiedStageNone')}
                      </SelectItem>
                      {stages.map((stage) => (
                        <SelectItem key={stage.id} value={stage.id}>
                          {stage.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.rich('calendarHint', {
                    link: (chunks) => (
                      <Link
                        href="/settings?tab=calendar"
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        {chunks}
                      </Link>
                    ),
                  })}
                </p>
              </>
            )}

            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="ai-max">{t('maxAutoReplies')}</Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    replyMode === 'qualify'
                      ? 'maxAutoRepliesQualifyDesc'
                      : 'maxAutoRepliesDesc',
                  )}
                </p>
              </div>
              <Input
                id="ai-max"
                type="number"
                min={1}
                max={20}
                value={maxPerConversation}
                onChange={(e) =>
                  setMaxPerConversation(
                    Math.min(20, Math.max(1, Number(e.target.value) || 1)),
                  )
                }
                disabled={disabled || !autoReplyEnabled}
                className="w-20"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-handoff">{t('handoffTo')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('handoffToDesc')}
              </p>
              <Select
                value={handoffAgentId || HANDOFF_QUEUE}
                onValueChange={(v) =>
                  setHandoffAgentId(!v || v === HANDOFF_QUEUE ? '' : v)
                }
                disabled={disabled || !autoReplyEnabled}
              >
                <SelectTrigger id="ai-handoff">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={HANDOFF_QUEUE}>
                    {t('handoffQueue')}
                  </SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {memberLabel(m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        {replyMode === 'qualify' && (
          <>
            <LeadMaterials
              materials={materials}
              onChange={setMaterials}
              disabled={disabled}
            />
            <LeadFollowUps
              nudgeHours={nudgeHours}
              onNudgeHoursChange={setNudgeHours}
              steps={followUps}
              onStepsChange={setFollowUps}
              disabled={disabled}
            />
            <LeadMissedCalls
              template={missedCallTemplate}
              onChange={setMissedCallTemplate}
              disabled={disabled}
            />
          </>
        )}

        <AiKnowledgeCard
          accountId={accountId}
          canEdit={canEdit}
          hasEmbeddingsKey={hasEmbeddingsKey}
        />

        <div className="flex items-center justify-between">
          {configured ? (
            <Button
              variant="ghost"
              onClick={handleRemove}
              disabled={!canEdit || removing}
              className="text-destructive hover:text-destructive"
            >
              {removing ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 h-4 w-4" />
              )}
              {t('remove')}
            </Button>
          ) : (
            <span />
          )}

          <Button onClick={handleSave} disabled={disabled}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ModeOption({
  value,
  title,
  children,
}: {
  value: ReplyMode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-md border border-border p-3 transition-colors has-data-checked:border-primary has-data-checked:bg-primary/5 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span>
        <span className="block text-sm font-medium text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}

/** Every pipeline stage of the account, in pipeline order. Best effort. */
async function fetchStages(
  accountId: string,
): Promise<{ id: string; label: string }[]> {
  const { data } = await createClient()
    .from('pipelines')
    .select('name, pipeline_stages(id, name, position)')
    .eq('account_id', accountId)
    .order('name');
  return (data ?? []).flatMap((pipeline) =>
    [...pipeline.pipeline_stages]
      .sort((a, b) => a.position - b.position)
      .map((stage) => ({
        id: stage.id as string,
        label: `${pipeline.name} · ${stage.name}`,
      })),
  );
}
