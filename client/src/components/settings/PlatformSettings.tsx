/** PlatformSettings — Platform admin LiveKit instance management (CRUD + metrics). */

import { useSettingsDraft } from "./phoneSettingsNavigation";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useToastStore } from "../../stores/toastStore";
import { useConfirm } from "../../hooks/useConfirm";
import {
  listLiveKitInstances,
  listLiveKitRegions,
  createLiveKitInstance,
  updateLiveKitInstance,
  deleteLiveKitInstance,
} from "../../api/admin";
import InstanceForm from "./InstanceForm";
import SettingsDetailBack from "./SettingsDetailBack";
import { lazy, Suspense } from "react";

// recharts is ~8 MB on disk and this panel is the only thing using it — admin-only, behind a
// LiveKit instance selection. Lazy so it is not in every user's first load.
const MetricsPanel = lazy(() => import("./MetricsPanel"));
import type { LiveKitInstanceAdmin } from "../../types";

function PlatformSettings() {
  return <LiveKitTab />;
}


function LiveKitTab() {
  const { t } = useTranslation("settings");
  const addToast = useToastStore((s) => s.addToast);
  const confirm = useConfirm();

  const tRef = useRef(t);
  tRef.current = t;

  // ─── State ───
  const [instances, setInstances] = useState<LiveKitInstanceAdmin[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  // Form state
  const [formUrl, setFormUrl] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [formApiSecret, setFormApiSecret] = useState("");
  const [formMaxServers, setFormMaxServers] = useState(0);
  const [formHetznerServerID, setFormHetznerServerID] = useState("");
  const [formRegion, setFormRegion] = useState("");
  // Served by the API so the picker cannot drift from what the server accepts.
  const [regions, setRegions] = useState<string[]>([]);

  // Delete migration target
  const [migrateTargetId, setMigrateTargetId] = useState("");

  const selectedInstance = useMemo(
    () => instances.find((i) => i.id === selectedId) ?? null,
    [instances, selectedId]
  );
  useSettingsDraft((isCreating || !!selectedInstance) && (
    formUrl !== (selectedInstance?.url ?? "") || !!formApiKey || !!formApiSecret ||
    formMaxServers !== (selectedInstance?.max_servers ?? 0) ||
    formHetznerServerID !== (selectedInstance?.hetzner_server_id ?? "") ||
    formRegion !== (selectedInstance?.region ?? "")
  ), isSaving);

  // ─── Fetch ───
  const fetchInstances = useCallback(async () => {
    try {
      setIsLoading(true);
      const res = await listLiveKitInstances();
      if (res.success && res.data) {
        setInstances(res.data);
      } else {
        addToast("error", res.error ?? tRef.current("platformInstanceLoadError"));
      }
    } catch {
      addToast("error", tRef.current("platformInstanceLoadError"));
    } finally {
      setIsLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    fetchInstances();
  }, [fetchInstances]);

  // Fetched once. A failure leaves the list empty, and the form falls back to showing only the
  // instance's current region — better than offering a stale set that the server may reject.
  useEffect(() => {
    let cancelled = false;
    listLiveKitRegions()
      .then((res) => {
        if (!cancelled && res.success && res.data) setRegions(res.data);
      })
      .catch(() => {
        /* the form degrades to the current value on its own */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isCreating) {
      setFormUrl("");
      setFormApiKey("");
      setFormApiSecret("");
      setFormMaxServers(0);
      setFormHetznerServerID("");
      setFormRegion("");
    } else {
      const inst = instances.find((i) => i.id === selectedId);
      if (inst) {
        setFormUrl(inst.url);
        setFormApiKey("");
        setFormApiSecret("");
        setFormMaxServers(inst.max_servers);
        setFormHetznerServerID(inst.hetzner_server_id ?? "");
        setFormRegion(inst.region ?? "");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, isCreating]);

  // ─── Create ───
  async function handleCreate() {
    if (!formUrl || !formApiKey || !formApiSecret) return;
    try {
      setIsSaving(true);
      const res = await createLiveKitInstance({
        url: formUrl,
        api_key: formApiKey,
        api_secret: formApiSecret,
        max_servers: formMaxServers,
        hetzner_server_id: formHetznerServerID || undefined,
        region: formRegion || undefined,
      });
      if (res.success && res.data) {
        setInstances((prev) => [...prev, res.data!]);
        setIsCreating(false);
        setSelectedId(res.data.id);
        addToast("success", t("platformInstanceCreated"));
      } else {
        addToast("error", res.error ?? t("platformInstanceCreateError"));
      }
    } catch {
      addToast("error", t("platformInstanceCreateError"));
    } finally {
      setIsSaving(false);
    }
  }

  // ─── Update ───
  async function handleUpdate() {
    if (selectedId === null) {
      addToast("error", t("platformNoInstanceSelected"));
      return;
    }

    const current = instances.find((i) => i.id === selectedId);
    if (!current) {
      addToast("error", t("platformNoInstanceSelected"));
      return;
    }

    const body: Record<string, string | number> = {};
    if (formUrl !== current.url) body.url = formUrl;
    if (formApiKey) body.api_key = formApiKey;
    if (formApiSecret) body.api_secret = formApiSecret;
    if (formMaxServers !== current.max_servers)
      body.max_servers = formMaxServers;
    if (formHetznerServerID !== (current.hetzner_server_id ?? ""))
      body.hetzner_server_id = formHetznerServerID;
    if (formRegion !== (current.region ?? "")) body.region = formRegion;

    if (Object.keys(body).length === 0) {
      addToast("info", t("platformNoChanges"));
      return;
    }

    try {
      setIsSaving(true);
      const res = await updateLiveKitInstance(selectedId, body);
      if (res.success && res.data) {
        const updated = res.data;
        setFormApiKey("");
        setFormApiSecret("");
        setInstances((prev) =>
          prev.map((i) => (i.id === updated.id ? updated : i))
        );
        addToast("success", t("platformInstanceUpdated"));
      } else {
        addToast("error", res.error ?? t("platformInstanceUpdateError"));
      }
    } catch {
      addToast("error", t("platformInstanceUpdateError"));
    } finally {
      setIsSaving(false);
    }
  }

  // ─── Delete ───
  async function handleDelete() {
    if (!selectedInstance) return;

    if (selectedInstance.server_count > 0) {
      if (!migrateTargetId) {
        addToast("error", t("platformMigrateTargetRequired"));
        return;
      }
    }

    const ok = await confirm({
      message:
        selectedInstance.server_count > 0
          ? t("platformDeleteMigrateConfirm", {
              count: selectedInstance.server_count,
            })
          : t("platformInstanceDeleteConfirm"),
      danger: true,
    });
    if (!ok) return;

    try {
      await deleteLiveKitInstance(
        selectedInstance.id,
        selectedInstance.server_count > 0 ? migrateTargetId : undefined
      );
      setInstances((prev) => prev.filter((i) => i.id !== selectedInstance.id));
      setSelectedId(null);
      setMigrateTargetId("");
      addToast("success", t("platformInstanceDeleted"));
    } catch {
      addToast("error", t("platformInstanceDeleteError"));
    }
  }

  // ─── Helpers ───
  function formatCapacity(inst: LiveKitInstanceAdmin) {
    if (inst.max_servers === 0) {
      return t("platformInstanceCapacityUnlimited", {
        count: inst.server_count,
      });
    }
    return t("platformInstanceCapacity", {
      count: inst.server_count,
      max: inst.max_servers,
    });
  }

  const formProps = {
    formUrl,
    setFormUrl,
    formApiKey,
    setFormApiKey,
    formApiSecret,
    setFormApiSecret,
    formMaxServers,
    setFormMaxServers,
    formHetznerServerID,
    formRegion,
    setFormRegion,
    regions,
    setFormHetznerServerID,
    isSaving,
  };

  // ─── Render ───
  return (
    <div
      className={`channel-settings-wrapper settings-drilldown${isCreating || selectedInstance ? " has-selection" : ""}`}
      style={{ flex: 1, minHeight: 0 }}
    >
      {/* Left Panel: Instance List */}
      <div className="role-list">
        <div className="channel-settings-header">
          <span className="channel-settings-header-label">
            {t("platformLiveKitInstances")}
          </span>
          <button
            className="settings-btn channel-settings-header-btn"
            onClick={() => {
              setIsCreating(true);
              setSelectedId(null);
            }}
          >
            +
          </button>
        </div>

        <div className="channel-settings-ch-list">
          {isLoading && <p className="no-channel">{t("loading")}</p>}

          {!isLoading && instances.length === 0 && (
            <p className="no-channel">{t("platformNoInstances")}</p>
          )}

          {instances.map((inst) => (
            <div
              key={inst.id}
              className={`role-list-item platform-instance-item${selectedId === inst.id ? " active" : ""}`}
              onClick={() => {
                setSelectedId(inst.id);
                setIsCreating(false);
              }}
            >
              <span className="role-list-name" title={inst.url}>
                {inst.url}
              </span>
              <span className="platform-instance-capacity">
                {formatCapacity(inst)}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Right Panel: Form + Monitoring */}
      <div className="channel-settings-right" style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        {(isCreating || selectedInstance) && (
          <SettingsDetailBack
            onBack={() => {
              setIsCreating(false);
              setSelectedId(null);
            }}
            label={isCreating ? null : selectedInstance?.url}
          />
        )}
        {isCreating ? (
          <InstanceForm
            mode="create"
            {...formProps}
            onSave={handleCreate}
            onCancel={() => setIsCreating(false)}
          />
        ) : selectedInstance ? (
          <div className="lk-edit-layout">
            <div className="lk-edit-form">
              <InstanceForm
                mode="edit"
                instance={selectedInstance}
                {...formProps}
                onSave={handleUpdate}
                onDelete={handleDelete}
                migrateTargetId={migrateTargetId}
                setMigrateTargetId={setMigrateTargetId}
                otherInstances={instances.filter(
                  (i) => i.id !== selectedInstance.id
                )}
              />
            </div>
            <div className="lk-edit-monitoring">
              <Suspense fallback={null}>
                <MetricsPanel instanceId={selectedInstance.id} />
              </Suspense>
            </div>
          </div>
        ) : (
          <div className="no-channel">
            {t("platformNoInstanceSelected")}
          </div>
        )}
      </div>
    </div>
  );
}

export default PlatformSettings;
