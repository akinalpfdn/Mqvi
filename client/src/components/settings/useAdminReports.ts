import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToastStore } from "../../stores/toastStore";
import type { APIResponse } from "../../types";

type ListReports<T> = (status?: string) => Promise<APIResponse<{ reports: T[]; total: number }>>;

export function useAdminReports<T>(list: ListReports<T>) {
  const { t } = useTranslation("settings");
  const addToast = useToastStore((s) => s.addToast);
  const [statusFilter, setStatusFilter] = useState("");
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const [result, setResult] = useState<{ statusFilter: string; revision: number; reports: T[] }>({ statusFilter: "", revision: -1, reports: [] });
  const isLoading = result.statusFilter !== statusFilter || result.revision !== revision;

  useEffect(() => {
    let current = true;
    list(statusFilter || undefined).then((res) => {
      if (!current) return;
      if (!res.success || !res.data) addToast("error", res.error ?? t("platformReportLoadError"));
      setResult({ statusFilter, revision, reports: res.data?.reports ?? [] });
    });
    return () => { current = false; };
  }, [list, statusFilter, revision, addToast, t]);

  return { reports: result.reports, isLoading, statusFilter, setStatusFilter, refresh };
}
