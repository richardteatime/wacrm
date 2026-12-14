"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { LeadAdsSubmission, LeadgenForm } from "@/lib/meta-lead-ads/types";

// Presentational lists for /lead-ads. They render data the APIs already
// stripped of secrets, answers, and raw payloads.

const KNOWN_ERRORS = new Set([
  "not_configured",
  "config_unreadable",
  "graph_timeout",
  "graph_error",
  "graph_invalid",
  "load_failed",
]);

/** Translated message for an API error category (unknown → generic). */
export function useLeadAdsError() {
  const t = useTranslations("LeadAds.errors");
  return (code: string | null | undefined) =>
    t(code && KNOWN_ERRORS.has(code) ? code : "generic");
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

export function FormsList({
  forms,
  error,
  loading,
}: {
  forms: LeadgenForm[];
  error: string | null;
  loading: boolean;
}) {
  const t = useTranslations("LeadAds.forms");
  const errorText = useLeadAdsError();
  if (loading) return <Muted>{t("loading")}</Muted>;
  if (error) return <p className="py-6 text-center text-sm text-destructive">{errorText(error)}</p>;
  if (forms.length === 0) return <Muted>{t("empty")}</Muted>;
  return (
    <ul className="divide-y divide-border">
      {forms.map((form) => (
        <li key={form.id} className="flex items-center justify-between gap-3 py-2 text-sm">
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{form.name}</p>
            <p className="text-xs text-muted-foreground">{t("formId", { id: form.id })}</p>
          </div>
          {form.status ? <Badge variant="outline">{form.status}</Badge> : null}
        </li>
      ))}
    </ul>
  );
}

export function SubmissionsTable({
  submissions,
  error,
}: {
  submissions: LeadAdsSubmission[];
  error: boolean;
}) {
  const t = useTranslations("LeadAds.submissions");
  const format = useFormatter();
  if (error) return <p className="py-6 text-center text-sm text-destructive">{t("error")}</p>;
  if (submissions.length === 0) return <Muted>{t("empty")}</Muted>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("submitted")}</TableHead>
          <TableHead>{t("source")}</TableHead>
          <TableHead>{t("contact")}</TableHead>
          <TableHead>{t("segment")}</TableHead>
          <TableHead>{t("deal")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {submissions.map((s) => {
          const person = s.name ?? (s.phone ? `+${s.phone}` : s.email ?? "—");
          return (
            <TableRow key={s.id}>
              <TableCell className="whitespace-nowrap">
                {format.dateTime(new Date(s.submitted_at), { dateStyle: "medium", timeStyle: "short" })}
              </TableCell>
              <TableCell>
                <p className="font-medium">{s.form_name ?? s.form_id ?? "—"}</p>
                <p className="text-xs text-muted-foreground">
                  {s.campaign_name ?? s.campaign_id ?? "—"}
                  {s.ad_name ? ` · ${s.ad_name}` : ""}
                </p>
              </TableCell>
              <TableCell>
                {s.contact_id ? (
                  <Link href={`/contacts/${s.contact_id}`} className="font-medium text-primary hover:underline">
                    {person}
                  </Link>
                ) : (
                  <p className="font-medium">{person}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {[s.phone ? `+${s.phone}` : null, s.email].filter(Boolean).join(" · ")}
                </p>
              </TableCell>
              <TableCell>
                <Badge variant="secondary">{s.segment}</Badge>
              </TableCell>
              <TableCell>
                {s.deal ? (
                  <Link href="/pipelines" className="text-primary hover:underline">
                    {s.deal.title}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{t("noDeal")}</span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
