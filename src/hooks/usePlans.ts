import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { Attachment, DuePreset, Plan } from '../lib/types';
import { currentWindowLabel } from '../lib/window';
import {
  loadStore,
  savePlans,
  exportPlans,
  importPlans,
  downloadTemplate,
} from '../lib/storage';
import { todayStr, type DateStr } from '../lib/date';
import { mergeAttachments } from '../lib/attachments';

function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function usePlans() {
  const [plans, setPlans] = useState<Plan[]>([]);
  /** 每天独立的记事本：key=日期 */
  const [dayNotes, setDayNotes] = useState<Record<string, string>>({});
  /** 快捷时间标签（持久化到 plans.json） */
  const [duePresets, setDuePresets] = useState<DuePreset[]>([]);
  const [selectedDate, setSelectedDate] = useState<DateStr>(todayStr());
  const [loading, setLoading] = useState(true);
  const saveTimer = useRef<number | null>(null);
  // 从磁盘重新加载的数据不应再触发自动保存，避免两个窗口来回写造成死循环
  const skipNextSave = useRef(false);

  useEffect(() => {
    let active = true;
    loadStore()
      .then((store) => {
        if (active) {
          setPlans(store.plans ?? []);
          setDayNotes(store.dayNotes ?? {});
          setDuePresets(store.duePresets ?? []);
          setLoading(false);
        }
      })
      .catch(() => setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  // 其他窗口（如桌面便签）改了数据时，重新从磁盘加载
  const reloadFromDisk = useCallback(async () => {
    try {
      const store = await loadStore();
      skipNextSave.current = true;
      setPlans(store.plans ?? []);
      setDayNotes(store.dayNotes ?? {});
      setDuePresets(store.duePresets ?? []);
    } catch (e) {
      console.warn('[planbook] 重新加载失败', e);
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const ready = listen<string>('planbook:plans-changed', (e) => {
      if (e.payload === currentWindowLabel()) return; // 自己写的，忽略
      void reloadFromDisk();
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      void ready.then(() => unlisten?.());
    };
  }, [reloadFromDisk]);

  // 改动后防抖 500ms 自动落盘
  useEffect(() => {
    if (loading) return;
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      savePlans(plans, dayNotes, duePresets).catch((e) =>
        console.error('[planbook] 保存失败', e),
      );
    }, 500);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [plans, dayNotes, duePresets, loading]);

  const plansByDate = useMemo(() => {
    const m = new Map<string, Plan[]>();
    for (const p of plans) {
      const arr = m.get(p.date) ?? [];
      arr.push(p);
      m.set(p.date, arr);
    }
    return m;
  }, [plans]);

  const selectedPlans = useMemo(
    () => plansByDate.get(selectedDate) ?? [],
    [plansByDate, selectedDate],
  );

  const addPlan = useCallback(
    (
      title: string,
      note?: string,
      dueAt?: string | null,
      attachments?: Attachment[],
    ) => {
      const now = new Date().toISOString();
      const plan: Plan = {
        id: uid(),
        date: selectedDate,
        title,
        note,
        done: false,
        createdAt: now,
        updatedAt: now,
        dueAt: dueAt ?? null,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      };
      setPlans((prev) => [...prev, plan]);
    },
    [selectedDate],
  );

  const updatePlan = useCallback((id: string, patch: Partial<Plan>) => {
    setPlans((prev) =>
      prev.map((p) =>
        p.id === id
          ? { ...p, ...patch, updatedAt: new Date().toISOString() }
          : p,
      ),
    );
  }, []);

  /** 拖拽绑定附件：基于最新状态累加，避免用过期快照覆盖已有附件 */
  const attachFiles = useCallback((id: string, added: Attachment[]) => {
    setPlans((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              attachments: mergeAttachments(p.attachments ?? [], added),
              updatedAt: new Date().toISOString(),
            }
          : p,
      ),
    );
  }, []);

  const removePlan = useCallback((id: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const togglePlan = useCallback((id: string) => {
    const now = new Date().toISOString();
    setPlans((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              done: !p.done,
              completedAt: !p.done ? now : null,
              updatedAt: now,
            }
          : p,
      ),
    );
  }, []);

  /** 设置某天的记事内容；空文本表示删除该天记事 */
  const setDayNote = useCallback((date: string, text: string) => {
    setDayNotes((prev) => {
      const next = { ...prev };
      if (text) next[date] = text;
      else delete next[date];
      return next;
    });
  }, []);

  const doExport = useCallback(async () => {
    const path = await exportPlans(plans, dayNotes, duePresets);
    if (path) alert(`已导出到：\n${path}`);
    else alert('已导出（浏览器下载）');
  }, [plans, dayNotes, duePresets]);

  const doImport = useCallback(async () => {
    try {
      const imported = await importPlans();
      if (imported) {
        setPlans(imported.plans ?? []);
        setDayNotes(imported.dayNotes ?? {});
        setDuePresets(imported.duePresets ?? []);
      }
    } catch (e) {
      alert(
        '导入失败：' +
          (e instanceof Error ? e.message : String(e)) +
          '\n\n可先点「模板」下载示例文件，按相同格式填写后再导入。',
      );
    }
  }, []);

  const doTemplate = useCallback(async () => {
    const path = await downloadTemplate();
    if (path) alert(`已下载模板到：\n${path}`);
    else alert('已下载模板（浏览器下载）');
  }, []);

  return {
    plans,
    dayNotes,
    setDayNote,
    duePresets,
    setDuePresets,
    selectedDate,
    setSelectedDate,
    selectedPlans,
    plansByDate,
    addPlan,
    updatePlan,
    attachFiles,
    removePlan,
    togglePlan,
    doExport,
    doImport,
    doTemplate,
    loading,
  };
}
