import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { Attachment, DuePreset, Plan } from '../lib/types';
import { getDayInfo } from '../lib/holidays';
import { formatDate, parseDate } from '../lib/date';
import { inspectPaths, type PathInfo } from '../lib/attachments';
import PlanItem from './PlanItem';
import DateTimePicker from './DateTimePicker';
import LabelDropdown from './LabelDropdown';
import NewTaskFromFilesDialog from './NewTaskFromFilesDialog';
import { Highlight } from './SearchDialog';

/** 搜索跳转定位请求：跳到某天记事本中的关键词位置 */
export interface NoteFocus {
  date: string;
  keyword: string;
  ts: number;
}

interface Props {
  date: string;
  plans: Plan[];
  /** 全量任务（跨天复制选中时使用） */
  allPlans: Plan[];
  /** 当天的记事内容（每天独立保存） */
  dayNote: string;
  onNoteChange: (text: string) => void;
  /** 搜索命中的定位请求（通过 ts 区分先后） */
  noteFocus: NoteFocus | null;
  /** 持久化的快捷时间标签 */
  duePresets: DuePreset[];
  onAdd: (
    title: string,
    note?: string,
    dueAt?: string | null,
    attachments?: Attachment[],
  ) => void;
  onToggle: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Plan>) => void;
  onAttach: (id: string, added: Attachment[]) => void;
  onRemove: (id: string) => void;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

interface Hit {
  planId: string | null;
  inPanel: boolean;
}

/** 复制文本：单天保持「标题（备注）（时长）」原格式，跨天按日期分组，每条带时长 */
function buildCopyBody(items: Plan[]): string {
  const fmt = (p: Plan) => {
    const note = p.note ? `（${p.note}）` : '';
    const dur = p.duration ? `（${p.duration === '01' ? '1' : p.duration}h）` : '';
    return `${p.title}${note}${dur}`;
  };
  const sorted = [...items].sort((a, b) =>
    a.date === b.date ? 0 : a.date < b.date ? -1 : 1,
  );
  const dates = [...new Set(sorted.map((p) => p.date))];
  if (dates.length === 1) return sorted.map(fmt).join('\n');
  return dates
    .map((d) => {
      const wd = WEEKDAYS[parseDate(d).getDay()];
      const head = `【${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日 周${wd}】`;
      return `${head}\n${sorted.filter((p) => p.date === d).map(fmt).join('\n')}`;
    })
    .join('\n');
}

/** Tauri 的拖拽坐标是物理像素，需换算成 CSS 像素再定位落点元素 */function hitTest(x: number, y: number): Hit {
  const dpr = window.devicePixelRatio || 1;
  const el = document.elementFromPoint(x / dpr, y / dpr);
  if (!el) return { planId: null, inPanel: false };
  return {
    planId: el.closest<HTMLElement>('[data-plan-id]')?.dataset.planId ?? null,
    inPanel: !!el.closest('.day-panel'),
  };
}

export default function DayPanel({
  date,
  plans,
  allPlans,
  dayNote,
  onNoteChange,
  noteFocus,
  duePresets,
  onAdd,
  onToggle,
  onUpdate,
  onAttach,
  onRemove,
}: Props) {
  const [text, setText] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // 复制选择：选中的计划才会出现在“复制选中”的导出文本里
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [blankActive, setBlankActive] = useState(false);
  const [newTaskInfos, setNewTaskInfos] = useState<PathInfo[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const d = parseDate(date);
  const weekday = WEEKDAYS[d.getDay()];
  const doneCount = plans.filter((p) => p.done).length;
  const dayInfo = getDayInfo(date);

  // 新添加的计划默认进入选择集合
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const p of plans) next.add(p.id);
      return next;
    });
  }, [plans]);

  // 打开应用 / 切换日期后自动把焦点放到添加输入框
  useEffect(() => {
    inputRef.current?.focus();
    setNoteEditing(false); // 切日期时退出记事编辑态
  }, [date]);

  // ---------- 每日任意记事 ----------
  const [noteEditing, setNoteEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const noteCancelRef = useRef(false);
  const noteViewRef = useRef<HTMLDivElement>(null);

  // 记事本高度：拖动上边缘调整，存本地数据，下次打开保持
  const [noteHeight, setNoteHeight] = useState(() => {
    const n = Number(localStorage.getItem('planbook:day-note-height'));
    return n >= 120 && n <= 620 ? n : 220;
  });
  const noteHeightRef = useRef(noteHeight);
  noteHeightRef.current = noteHeight;
  const noteDragRef = useRef<{ y: number; h: number } | null>(null);

  const onNoteResizeMove = useCallback((e: MouseEvent) => {
    const drag = noteDragRef.current;
    if (!drag) return;
    const next = Math.min(620, Math.max(120, drag.h + (drag.y - e.clientY)));
    noteHeightRef.current = next;
    setNoteHeight(next);
  }, []);
  const onNoteResizeEnd = useCallback(() => {
    noteDragRef.current = null;
    document.body.style.userSelect = '';
    localStorage.setItem('planbook:day-note-height', String(noteHeightRef.current));
    window.removeEventListener('mousemove', onNoteResizeMove);
    window.removeEventListener('mouseup', onNoteResizeEnd);
  }, [onNoteResizeMove]);

  const startNoteResize = (e: ReactMouseEvent) => {
    e.preventDefault();
    noteDragRef.current = { y: e.clientY, h: noteHeightRef.current };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onNoteResizeMove);
    window.addEventListener('mouseup', onNoteResizeEnd);
  };

  // 组件卸载时清理拖拽监听
  useEffect(
    () => () => {
      window.removeEventListener('mousemove', onNoteResizeMove);
      window.removeEventListener('mouseup', onNoteResizeEnd);
      document.body.style.userSelect = '';
    },
    [onNoteResizeMove, onNoteResizeEnd],
  );

  const startNoteEdit = () => {
    setNoteDraft(dayNote);
    noteCancelRef.current = false;
    setNoteEditing(true);
  };
  const commitNote = () => {
    setNoteEditing(false);
    if (noteCancelRef.current) {
      noteCancelRef.current = false;
      return;
    }
    const t = noteDraft.trim();
    if (t !== dayNote) onNoteChange(t);
  };
  const cancelNote = () => {
    noteCancelRef.current = true;
    setNoteEditing(false);
  };

  // 搜索命中：退出编辑态显示高亮，并滚动到关键词位置
  const noteFocusTs = noteFocus?.ts;
  const noteFocusDate = noteFocus?.date;
  const noteFocusKw = noteFocus?.keyword ?? '';
  useEffect(() => {
    if (!noteFocusTs || noteFocusDate !== date) return;
    setNoteEditing(false);
    const t = window.setTimeout(() => {
      noteViewRef.current
        ?.querySelector('mark')
        ?.scrollIntoView({ block: 'center' });
    }, 200);
    return () => window.clearTimeout(t);
  }, [noteFocusTs, noteFocusDate, date]);

  // 选中集合跨天保留：统计时用全量任务，勾过其它日期的任务也会算进来
  const selectedAll = allPlans.filter((p) => selected.has(p.id));
  const selectedCount = selectedAll.length;
  const selectedDays = new Set(selectedAll.map((p) => p.date)).size;

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 按日期范围复制：选起止日期一键导出该范围内的任务
  const [rangeOpen, setRangeOpen] = useState(false);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [rangeDoneOnly, setRangeDoneOnly] = useState(true);
  const rangeRef = useRef<HTMLDivElement>(null);

  const openRange = () => {
    // 默认范围：当前日期所在周的周一 ~ 当前日期
    const mon = parseDate(date);
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    setRangeFrom(formatDate(mon));
    setRangeTo(date);
    setRangeOpen(true);
  };

  // 点击面板外自动关闭
  useEffect(() => {
    if (!rangeOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (rangeRef.current && !rangeRef.current.contains(e.target as Node)) {
        setRangeOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [rangeOpen]);

  const rangeLo =
    rangeFrom && rangeTo ? (rangeFrom <= rangeTo ? rangeFrom : rangeTo) : '';
  const rangeHi =
    rangeFrom && rangeTo ? (rangeFrom <= rangeTo ? rangeTo : rangeFrom) : '';
  const rangeCount =
    rangeLo && rangeHi
      ? allPlans.filter(
          (p) =>
            p.date >= rangeLo && p.date <= rangeHi && (!rangeDoneOnly || p.done),
        ).length
      : 0;

  const handleRangeCopy = async () => {
    if (!rangeLo || !rangeHi || rangeCount === 0) return;
    const items = allPlans.filter(
      (p) =>
        p.date >= rangeLo && p.date <= rangeHi && (!rangeDoneOnly || p.done),
    );
    const ok = await copyText(buildCopyBody(items));
    if (ok) {
      setRangeOpen(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const copyText = async (value: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // 回退到 execCommand
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopy = async () => {
    const toCopy = allPlans.filter((p) => selected.has(p.id));
    if (toCopy.length === 0) return;
    const ok = await copyText(buildCopyBody(toCopy));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const handleAdd = () => {
    const t = text.trim();
    if (!t) return;
    onAdd(t, undefined, due);
    setText('');
    setDue(null);
  };

  const handleDrop = useCallback(
    async (paths: string[], pos: { x: number; y: number }) => {
      setDropTargetId(null);
      setBlankActive(false);
      if (paths.length === 0) return;
      const infos = await inspectPaths(paths);
      const valid = infos.filter((i) => i.exists);
      if (valid.length === 0) return;
      const added: Attachment[] = valid.map((i) => ({
        path: i.path,
        name: i.name,
        kind: i.kind,
      }));
      const hit = hitTest(pos.x, pos.y);
      if (hit.planId) {
        onAttach(hit.planId, added);
        return;
      }
      // 落在面板空白处：弹窗让用户决定标题，再新建任务
      if (hit.inPanel) setNewTaskInfos(valid);
    },
    [onAttach],
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    try {
      getCurrentWebview()
        .onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === 'leave') {
            setDropTargetId(null);
            setBlankActive(false);
            return;
          }
          if (p.type === 'drop') {
            void handleDrop(p.paths, p.position);
            return;
          }
          const hit = hitTest(p.position.x, p.position.y);
          setDropTargetId(hit.planId);
          setBlankActive(hit.inPanel && !hit.planId);
        })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // 纯浏览器预览时没有 Tauri 拖拽事件，忽略
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, [handleDrop]);

  const confirmNewTask = (title: string) => {
    if (!newTaskInfos) return;
    const attachments: Attachment[] = newTaskInfos.map((i) => ({
      path: i.path,
      name: i.name,
      kind: i.kind,
    }));
    onAdd(title, undefined, null, attachments);
    setNewTaskInfos(null);
  };

  return (
    <section className="day-panel">
      <header className="day-header">
        <div>
          <div className="day-title">
            {d.getMonth() + 1}月{d.getDate()}日
          </div>
          <div className="day-sub">
            星期{weekday}
            {dayInfo.kind === 'holiday' && (
              <span className="chip rest">{dayInfo.name} · 放假</span>
            )}
            {dayInfo.kind === 'makeup' && (
              <span className="chip work">{dayInfo.name} · 调休上班</span>
            )}
            {dayInfo.kind === 'weekend' && (
              <span className="chip soft">周末</span>
            )}
            {dayInfo.festival && (
              <span className="chip fest">{dayInfo.festival}</span>
            )}
          </div>
        </div>
        <div className="day-actions">
          <div className="day-progress">
            {plans.length ? `${doneCount}/${plans.length} 已完成` : '暂无计划'}
          </div>
          {selectedDays > 1 && (
            <button
              className="clear-sel"
              onClick={() => setSelected(new Set())}
              title="取消所有勾选（含其它日期）"
            >
              清空
            </button>
          )}
          <div className="range-wrap" ref={rangeRef}>
            <button
              className="range-btn"
              onClick={openRange}
              title="选一个日期范围，一键复制该范围内的任务"
            >
              按日期复制
            </button>
            {rangeOpen && (
              <div className="range-pop">
                <div className="range-title">按日期范围复制</div>
                <div className="range-row">
                  <input
                    type="date"
                    value={rangeFrom}
                    onChange={(e) => setRangeFrom(e.target.value)}
                  />
                  <span className="range-sep">至</span>
                  <input
                    type="date"
                    value={rangeTo}
                    onChange={(e) => setRangeTo(e.target.value)}
                  />
                </div>
                <label className="range-check">
                  <input
                    type="checkbox"
                    checked={rangeDoneOnly}
                    onChange={(e) => setRangeDoneOnly(e.target.checked)}
                  />
                  仅已完成任务
                </label>
                <div className="range-foot">
                  <span className="range-count">{rangeCount} 条任务</span>
                  <button className="range-cancel" onClick={() => setRangeOpen(false)}>
                    取消
                  </button>
                  <button
                    className="copy-btn"
                    onClick={handleRangeCopy}
                    disabled={rangeCount === 0}
                  >
                    复制
                  </button>
                </div>
              </div>
            )}
          </div>
          <button
            className="copy-btn"
            onClick={handleCopy}
            disabled={selectedCount === 0}
          >
            {copied
              ? '已复制'
              : `复制选中(${selectedCount}${selectedDays > 1 ? `·${selectedDays}天` : ''})`}
          </button>
        </div>
      </header>

      <div className="add-row">
        <input
          ref={inputRef}
          value={text}
          placeholder="添加今日计划，回车保存"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAdd();
          }}
        />
        <button onClick={handleAdd}>添加</button>
      </div>
      <div className="add-due">
        <span>截止时间</span>
        <DateTimePicker value={due} onChange={setDue} placeholder="设置截止时间" />
        <LabelDropdown value={due} anchorDate={date} onChange={setDue} presets={duePresets} />
      </div>

      <ul className={`plan-list${blankActive ? ' drop-blank' : ''}`}>
        {plans.length === 0 && (
          <li className="empty">这一天还没有计划，写下第一件想做的事吧。</li>
        )}
        {plans.map((p) => (
          <PlanItem
            key={p.id}
            plan={p}
            selected={selected.has(p.id)}
            dropTarget={dropTargetId === p.id}
            onToggleSelect={toggleSelect}
            onToggle={onToggle}
            onUpdate={onUpdate}
            onRemove={onRemove}
            duePresets={duePresets}
          />
        ))}
      </ul>

      {/* 每日任意记事：每天独立保存，可被全局搜索并定位到关键词 */}
      <div className="day-note" style={{ height: noteHeight }}>
        <div
          className="day-note-resizer"
          onMouseDown={startNoteResize}
          title="拖动上边缘调整记事区域高度（自动记住）"
        >
          <span className="day-note-grip" />
        </div>
        <div className="day-note-head">
          <span className="day-note-label">📝 当日记事</span>
          {dayNote && !noteEditing && (
            <span className="day-note-len">{dayNote.length} 字 · 点击编辑</span>
          )}
        </div>
        {noteEditing ? (
          <textarea
            className="day-note-input"
            autoFocus
            value={noteDraft}
            rows={6}
            placeholder="记点什么…（失焦自动保存，Esc 取消）"
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancelNote();
            }}
          />
        ) : dayNote ? (
          <div
            className="day-note-view"
            ref={noteViewRef}
            onClick={startNoteEdit}
          >
            <Highlight
              text={dayNote}
              q={noteFocusDate === date ? noteFocusKw : ''}
            />
          </div>
        ) : (
          <div className="day-note-empty" onClick={startNoteEdit}>
            记点什么…（每天独立保存，可被搜索）
          </div>
        )}
      </div>

      {newTaskInfos && (
        <NewTaskFromFilesDialog
          infos={newTaskInfos}
          onCancel={() => setNewTaskInfos(null)}
          onConfirm={confirmNewTask}
        />
      )}
    </section>
  );
}
