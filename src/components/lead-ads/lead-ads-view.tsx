"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  LeadAdsSubmission,
  LeadgenForm,
  PublicLeadAdsConfig,
} from "@/lib/meta-lead-ads/types";
import { LEADGEN_CALLBACK_PATH } from "@/lib/meta-lead-ads/types";

import { FormsList, SubmissionsTable, useLeadAdsError } from "./lead-ads-tables";

// /lead-ads: Meta Lead Ads connection (admin edit), Meta forms list, and
// received leads. Secret inputs always start empty: the API never sends
// a stored secret back, and a blank secret on save keeps the stored one.

const FIELDS = ["app_id", "page_id", "app_secret", "page_access_token", "verify_token"] as const;
type Field = (typeof FIELDS)[number];
const SECRET_FIELDS = new Set<Field>(["app_secret", "page_access_token", "verify_token"]);
const EMPTY: Record<Field, string> = {
  app_id: "",
  page_id: "",
  app_secret: "",
  page_access_token: "",
  verify_token: "",
};

const noSubscribe = () => () => {};

async function getJson(url: string, init?: RequestInit) {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

export function LeadAdsView() {
  const t = useTranslations("LeadAds");
  const errorText = useLeadAdsError();
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");

  const [config, setConfig] = useState<PublicLeadAdsConfig | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configError, setConfigError] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [forms, setForms] = useState<LeadgenForm[]>([]);
  const [formsError, setFormsError] = useState<string | null>(null);
  const [formsLoading, setFormsLoading] = useState(false);

  const [submissions, setSubmissions] = useState<LeadAdsSubmission[]>([]);
  const [submissionsError, setSubmissionsError] = useState(false);

  const applyConfig = useCallback((next: PublicLeadAdsConfig | null) => {
    setConfig(next);
    setValues({ ...EMPTY, app_id: next?.app_id ?? "", page_id: next?.page_id ?? "" });
  }, []);

  const loadForms = useCallback(async () => {
    setFormsLoading(true);
    try {
      const { ok, data } = await getJson("/api/meta/lead-ads/forms");
      setForms(ok ? ((data.forms as LeadgenForm[]) ?? []) : []);
      setFormsError(ok ? null : String(data.error ?? "generic"));
    } catch {
      setFormsError("generic");
    } finally {
      setFormsLoading(false);
    }
  }, []);

  const loadSubmissions = useCallback(async () => {
    try {
      const { ok, data } = await getJson("/api/meta/lead-ads/submissions");
      setSubmissions(ok ? ((data.submissions as LeadAdsSubmission[]) ?? []) : []);
      setSubmissionsError(!ok);
    } catch {
      setSubmissionsError(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { ok, data } = await getJson("/api/meta/lead-ads/config");
        if (!active) return;
        if (!ok) {
          setConfigError(true);
          return;
        }
        const next = (data.config as PublicLeadAdsConfig | null) ?? null;
        applyConfig(next);
        setCanEdit(Boolean(data.can_edit));
        if (next && data.can_edit) void loadForms();
      } catch {
        if (active) setConfigError(true);
      } finally {
        if (active) setConfigLoaded(true);
      }
    })();
    void loadSubmissions();
    return () => {
      active = false;
    };
  }, [applyConfig, loadForms, loadSubmissions]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const { ok, data } = await getJson("/api/meta/lead-ads/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(values),
      });
      if (ok) {
        applyConfig(data.config as PublicLeadAdsConfig);
        toast.success(t("connection.saved"));
        void loadForms();
      } else if (data.error === "invalid_field" && typeof data.field === "string") {
        toast.error(t("errors.invalid_field", { field: t(`fields.${data.field as Field}`) }));
      } else if (data.error === "page_already_connected") {
        toast.error(t("errors.page_already_connected"));
      } else {
        toast.error(t("errors.save_failed"));
      }
    } catch {
      toast.error(t("errors.save_failed"));
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    try {
      const { ok, data } = await getJson("/api/meta/lead-ads/test", { method: "POST" });
      if (ok) {
        const page = data.page as { id: string; name: string | null };
        toast.success(t("connection.testOk", { name: page.name ?? page.id }));
        setConfig((c) => (c ? { ...c, page_name: page.name } : c));
      } else {
        toast.error(errorText(String(data.error ?? "")));
      }
    } catch {
      toast.error(errorText(null));
    } finally {
      setTesting(false);
    }
  }

  const callbackUrl = `${origin}${LEADGEN_CALLBACK_PATH}`;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 lg:p-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("connection.title")}</CardTitle>
          <CardDescription>
            {config?.page_name
              ? t("connection.connectedTo", { name: config.page_name })
              : config
                ? t("connection.savedNotTested")
                : t("connection.notConfigured")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lead-ads-callback">{t("connection.callbackUrl")}</Label>
            <Input id="lead-ads-callback" readOnly value={callbackUrl} />
            <p className="text-xs text-muted-foreground">{t("connection.callbackHelp")}</p>
          </div>

          {configError ? (
            <p className="text-sm text-destructive">{t("errors.load_failed")}</p>
          ) : !configLoaded ? null : canEdit ? (
            <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
              {FIELDS.map((field) => (
                <div key={field} className="flex flex-col gap-1.5">
                  <Label htmlFor={`lead-ads-${field}`}>{t(`fields.${field}`)}</Label>
                  <Input
                    id={`lead-ads-${field}`}
                    type={SECRET_FIELDS.has(field) ? "password" : "text"}
                    autoComplete="off"
                    inputMode={SECRET_FIELDS.has(field) ? undefined : "numeric"}
                    value={values[field]}
                    placeholder={SECRET_FIELDS.has(field) && config ? t("connection.secretSaved") : ""}
                    onChange={(e) => setValues((v) => ({ ...v, [field]: e.target.value }))}
                  />
                </div>
              ))}
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button type="submit" disabled={saving}>
                  {saving ? t("connection.saving") : t("connection.save")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!config || testing}
                  onClick={testConnection}
                >
                  {testing ? t("connection.testing") : t("connection.test")}
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              {config
                ? t("connection.readOnly", { appId: config.app_id, pageId: config.page_id })
                : t("connection.adminOnly")}
            </p>
          )}
        </CardContent>
      </Card>

      {canEdit ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("forms.title")}</CardTitle>
            <CardDescription>{t("forms.description")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <FormsList
              forms={forms}
              error={config ? formsError : "not_configured"}
              loading={formsLoading}
            />
            {config ? (
              <Button variant="outline" size="sm" className="self-start" onClick={loadForms}>
                {t("forms.refresh")}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("submissions.title")}</CardTitle>
          <CardDescription>{t("submissions.description")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <SubmissionsTable submissions={submissions} error={submissionsError} />
          <Button variant="outline" size="sm" className="self-start" onClick={loadSubmissions}>
            {t("submissions.refresh")}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
