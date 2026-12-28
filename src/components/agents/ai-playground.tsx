'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Bot, CalendarDays, Clock, RotateCcw, Send, Loader2, UserCircle2, ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { LeadOutcome } from '@/lib/ai/lead-agent/decision';
import {
  asRead,
  typingMs,
  type LeadMessage,
} from '@/lib/ai/lead-agent/messages';
import { MATERIAL_ICON } from '@/components/settings/lead-materials';

/** One message of the chat: a reply can take several. */
interface Turn extends LeadMessage {
  role: 'user' | 'assistant';
  /** assistant-only: the agent signalled a human handoff on this turn. */
  handoff?: boolean;
  /** assistant-only, `qualify` mode: what the agent made of the lead. */
  lead?: {
    outcome: LeadOutcome;
    reason: string;
    summary: string;
    /** When the call it would have booked on this turn is. */
    call: string | null;
  };
  /** Not a message: the lead says nothing for so many hours. */
  silentFor?: number;
  /** And neither does the agent. */
  staysSilent?: boolean;
}

/** A time the agent would write first, if nobody answers. */
interface Nudge {
  nth: number;
  hours: number;
}

const OUTCOME_KEY: Record<LeadOutcome, string> = {
  continue: 'outcomeContinue',
  qualified: 'outcomeQualified',
  not_qualified: 'outcomeNotQualified',
  needs_human: 'outcomeNeedsHuman',
  opted_out: 'outcomeOptedOut',
};

export function AiPlayground({ onGoToSetup }: { onGoToSetup?: () => void }) {
  const t = useTranslations('Agents.playground');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [nudge, setNudge] = useState<Nudge | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const verdict = turns[turns.length - 1]?.lead;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [turns, sending]);

  /**
   * Show what the agent says to the chat so far plus `last`: something the
   * lead wrote, or their silence. False, with the chat as it was, when there
   * is no answer.
   */
  const ask = async (last: Turn, nth?: number): Promise<boolean> => {
    const next = [...turns, last];
    setTurns(next);
    setSending(true);
    try {
      const res = await fetch('/api/ai/playground', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Send only role+content — the server ignores anything else.
        body: JSON.stringify({
          messages: next.map((t) => ({ role: t.role, content: asRead(t) })),
          nudge: nth,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === 'ai_not_configured') {
          toast.error(t('notConfigured'));
        } else {
          toast.error(data.error ?? t('noReply'));
        }
        setTurns(turns);
        return false;
      }
      // One at a time, at the pace of WhatsApp. What the agent made of it
      // comes with the last one, or alone if it says nothing.
      const replies: Turn[] = ((data.messages ?? []) as LeadMessage[]).map(
        (message) => ({ role: 'assistant', ...message }),
      );
      if (replies.length === 0) {
        replies.push({ role: 'assistant', text: '', staysSilent: nth !== undefined });
      }
      Object.assign(replies[replies.length - 1], {
        handoff: Boolean(data.handoff),
        // Writing first does not change its mind.
        lead: nth ? verdict : data.lead,
      });
      for (const [i, reply] of replies.entries()) {
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, typingMs(reply)));
        }
        setTurns([...next, ...replies.slice(0, i + 1)]);
      }
      setNudge(data.nudge ?? null);
      return true;
    } catch {
      toast.error(t('unreachable'));
      setTurns(turns);
      return false;
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    if (!(await ask({ role: 'user', text }))) setInput(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="flex h-[60vh] min-h-[420px] flex-col rounded-xl border border-border bg-card">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium text-foreground">{t('title')}</span>
          <span className="text-xs text-muted-foreground">
            {t('subtitle')}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setTurns([]);
            setNudge(null);
          }}
          disabled={turns.length === 0 || sending}
          className="text-muted-foreground"
        >
          <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> {t('reset')}
        </Button>
      </div>

      {/* Transcript */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4">
        {turns.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-muted-foreground">
            <Bot className="mb-2 h-8 w-8 text-muted-foreground/60" />
            <p>{t('emptyTitle')}</p>
            <p className="mt-1 text-xs">
              {t('emptyDesc')}
            </p>
            {onGoToSetup && (
              <Button
                variant="link"
                size="sm"
                onClick={onGoToSetup}
                className="mt-1 h-auto p-0 text-xs"
              >
                {t('goToSetup')} <ArrowRight className="ml-1 h-3 w-3" />
              </Button>
            )}
          </div>
        )}

        {turns.map((turn, i) => (
          <Bubble key={i} turn={turn} before={turns[i - 1]} />
        ))}

        {verdict && (
          <section
            aria-label={t('verdict')}
            className="mt-4 ml-7 max-w-[80%] space-y-1.5 border-l-2 border-border pl-3 text-xs text-muted-foreground"
          >
            <p className="flex flex-wrap items-center gap-2">
              {t('verdict')}
              <Badge variant={verdict.outcome === 'qualified' ? 'default' : 'secondary'}>
                {t(OUTCOME_KEY[verdict.outcome])}
              </Badge>
              {verdict.reason}
            </p>
            {verdict.summary && (
              <p className="whitespace-pre-line text-foreground">{verdict.summary}</p>
            )}
          </section>
        )}

        {nudge && !sending && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void ask({ role: 'assistant', text: '', silentFor: nudge.hours }, nudge.nth)
            }
            className="mt-4 ml-7"
          >
            <Clock className="mr-1.5 h-3.5 w-3.5" />
            {t('seeSilence', { hours: nudge.hours })}
          </Button>
        )}

        {sending && (
          <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Bot className="h-5 w-5 text-primary" />
            <Loader2 className="h-4 w-4 animate-spin" /> {t('thinking')}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="flex items-end gap-2 border-t border-border p-3">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('placeholder')}
          rows={1}
          className="flex-1 resize-none rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
        />
        <Button
          size="sm"
          onClick={send}
          disabled={!input.trim() || sending}
          className="h-9 w-9 shrink-0 p-0"
        >
          {sending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </Button>
      </div>
    </div>
  );
}

function Bubble({ turn, before }: { turn: Turn; before?: Turn }) {
  const t = useTranslations('Agents.playground');
  const isOurs = turn.role === 'assistant';
  // Messages in a row stay close, as in a chat.
  const goesOn = before?.role === turn.role && !before.silentFor;
  const { text, media } = turn;
  if (turn.silentFor || turn.staysSilent) {
    return (
      <p className="mt-4 text-center text-xs text-muted-foreground">
        {turn.silentFor ? t('silentFor', { hours: turn.silentFor }) : t('staysSilent')}
      </p>
    );
  }
  // Silence: what the agent made of it is shown below.
  if (!text && !turn.handoff && !turn.lead?.call) return null;
  const Icon = media && MATERIAL_ICON[media.kind];
  return (
    <div
      className={cn(
        'flex gap-2',
        isOurs ? 'justify-start' : 'justify-end',
        before && (goesOn ? 'mt-1' : 'mt-4'),
      )}
    >
      {isOurs && (
        <Bot
          className={cn(
            'mt-1 h-5 w-5 shrink-0 text-primary',
            goesOn && 'invisible',
          )}
        />
      )}
      <div
        className={cn(
          'max-w-[80%] rounded-2xl px-3.5 py-2 text-sm',
          isOurs
            ? 'rounded-bl-sm bg-muted text-foreground'
            : 'rounded-br-sm bg-primary text-primary-foreground',
        )}
      >
        {Icon ? (
          <a
            href={media.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 underline-offset-4 hover:underline"
          >
            <Icon aria-hidden className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{text}</span>
          </a>
        ) : (
          text && <p className="whitespace-pre-wrap break-words">{text}</p>
        )}
        {isOurs && turn.handoff && (
          <p
            className={cn(
              'flex items-center gap-1 text-xs text-amber-500',
              text && 'mt-1.5 border-t border-border/50 pt-1.5',
            )}
          >
            <UserCircle2 className="h-3.5 w-3.5" />
            {t('handoff')}
          </p>
        )}
        {turn.lead?.call && (
          <p className="mt-1.5 flex items-start gap-1 border-t border-border/50 pt-1.5 text-xs text-muted-foreground">
            <CalendarDays className="mt-px h-3.5 w-3.5 shrink-0" />
            {t('call', { time: turn.lead.call })}
          </p>
        )}
      </div>
      {!isOurs && (
        <UserCircle2 className="mt-1 h-5 w-5 shrink-0 text-muted-foreground" />
      )}
    </div>
  );
}
