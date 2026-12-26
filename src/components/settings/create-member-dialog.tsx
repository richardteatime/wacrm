'use client';

// ============================================================
// CreateMemberDialog
//
// Admin-only modal that creates a brand-new login directly in the
// current account: email + password (+ optional full name) + role.
// POST /api/account/members creates the Auth user already confirmed,
// so NO invitation and NO confirmation email is sent — the teammate
// can sign in immediately. The password is never shown again after
// the request; on success the dialog closes and resets its state.
// ============================================================

import { useState } from 'react';
import { toast } from 'sonner';
import { Loader2, UserPlus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTranslations } from 'next-intl';

export type CreateMemberRole = 'admin' | 'agent' | 'viewer';

export interface CreateMemberFormState {
  email: string;
  password: string;
  fullName: string;
  role: CreateMemberRole;
}

// Mirrors the server limits in src/app/api/account/members/route.ts.
const MIN_PASSWORD_LEN = 12;
const MAX_PASSWORD_LEN = 72;
const MAX_FULL_NAME_LEN = 120;
const MAX_EMAIL_LEN = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type ValidationErrorKey = 'emailInvalid' | 'passwordTooShort' | 'fullNameTooLong';

export type CreateMemberValidation =
  | { ok: true; payload: CreateMemberFormState }
  | { ok: false; errorKey: ValidationErrorKey };

export function validateCreateMemberInput(
  input: CreateMemberFormState,
): CreateMemberValidation {
  const email = input.email.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) {
    return { ok: false, errorKey: 'emailInvalid' };
  }
  if (input.password.length < MIN_PASSWORD_LEN) {
    return { ok: false, errorKey: 'passwordTooShort' };
  }
  const fullName = input.fullName.trim();
  if (fullName.length > MAX_FULL_NAME_LEN) {
    return { ok: false, errorKey: 'fullNameTooLong' };
  }
  return {
    ok: true,
    payload: { email, password: input.password, fullName, role: input.role },
  };
}

const EMPTY_FORM: CreateMemberFormState = {
  email: '',
  password: '',
  fullName: '',
  role: 'agent',
};

interface CreateMemberFormProps {
  value: CreateMemberFormState;
  onChange: (next: CreateMemberFormState) => void;
  submitting: boolean;
  error: string | null;
}

export function CreateMemberForm({
  value,
  onChange,
  submitting,
  error,
}: CreateMemberFormProps) {
  const t = useTranslations('Settings.createMember');
  const tRoles = useTranslations('Settings.roles');

  return (
    <div className="space-y-4 py-2">
      <div className="rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-xs text-foreground">
        {t('noEmailNotice')}
      </div>

      <div className="space-y-2">
        <Label htmlFor="create-member-email" className="text-muted-foreground">
          {t('emailLabel')}
        </Label>
        <Input
          id="create-member-email"
          type="email"
          autoComplete="off"
          placeholder={t('emailPlaceholder')}
          value={value.email}
          disabled={submitting}
          maxLength={MAX_EMAIL_LEN}
          onChange={(e) => onChange({ ...value, email: e.target.value })}
          className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="create-member-password" className="text-muted-foreground">
          {t('passwordLabel')}
        </Label>
        <Input
          id="create-member-password"
          type="password"
          autoComplete="new-password"
          value={value.password}
          disabled={submitting}
          maxLength={MAX_PASSWORD_LEN}
          onChange={(e) => onChange({ ...value, password: e.target.value })}
          className="bg-muted border-border text-foreground"
        />
        <p className="text-xs text-muted-foreground">{t('passwordHint')}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="create-member-name" className="text-muted-foreground">
          {t('fullNameLabel')}{' '}
          <span className="text-xs text-muted-foreground">{t('optional')}</span>
        </Label>
        <Input
          id="create-member-name"
          placeholder={t('fullNamePlaceholder')}
          value={value.fullName}
          disabled={submitting}
          maxLength={MAX_FULL_NAME_LEN}
          onChange={(e) => onChange({ ...value, fullName: e.target.value })}
          className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
        />
      </div>

      <div className="space-y-2">
        <Label className="text-muted-foreground">{t('roleLabel')}</Label>
        <Select
          value={value.role}
          onValueChange={(v) =>
            v && onChange({ ...value, role: v as CreateMemberRole })
          }
        >
          <SelectTrigger
            className="w-full bg-muted border-border text-foreground"
            disabled={submitting}
          >
            <SelectValue>{tRoles(value.role)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="admin">{tRoles('admin')}</SelectItem>
            <SelectItem value="agent">{tRoles('agent')}</SelectItem>
            <SelectItem value="viewer">{tRoles('viewer')}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {tRoles(`${value.role}Hint` as 'adminHint' | 'agentHint' | 'viewerHint')}
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface CreateMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful create so the parent re-fetches members. */
  onCreated: () => void;
}

export function CreateMemberDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateMemberDialogProps) {
  const t = useTranslations('Settings.createMember');
  const [form, setForm] = useState<CreateMemberFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    // Drops the password from memory as soon as the dialog closes.
    setForm(EMPTY_FORM);
    setError(null);
    setSubmitting(false);
  }

  async function handleCreate() {
    const checked = validateCreateMemberInput(form);
    if (!checked.ok) {
      setError(t(checked.errorKey));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/account/members', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: checked.payload.email,
          password: checked.payload.password,
          fullName: checked.payload.fullName || undefined,
          role: checked.payload.role,
        }),
      });

      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setError(
          typeof payload.error === 'string' ? payload.error : t('createFailed'),
        );
        return;
      }

      const data = (await res.json()) as { member: { email: string } };
      toast.success(t('createdToast', { email: data.member.email }));
      reset();
      onCreated();
      onOpenChange(false);
    } catch {
      setError(t('networkError'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="bg-popover border-border sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-popover-foreground">
            <UserPlus className="size-4 text-primary" />
            {t('dialogTitle')}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t('dialogDesc')}
          </DialogDescription>
        </DialogHeader>

        <CreateMemberForm
          value={form}
          onChange={setForm}
          submitting={submitting}
          error={error}
        />

        <DialogFooter className="bg-popover border-border">
          <Button
            variant="outline"
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
            disabled={submitting}
            className="border-border text-muted-foreground hover:bg-muted"
          >
            {t('cancel')}
          </Button>
          <Button
            onClick={handleCreate}
            disabled={submitting}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {submitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('creating')}
              </>
            ) : (
              t('create')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
