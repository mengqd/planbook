import { useEffect, useRef, useState } from 'react';
import { confirm } from '@tauri-apps/plugin-dialog';
import type { DuePreset, Plan } from '../lib/types';
import { formatTime, dueStatus } from '../lib/date';
import DateTimePicker from './DateTimePicker';
import LabelDropdown from './LabelDropdown';
import AttachmentList from './AttachmentList';

interface Props {
  plan: Plan;
  selected: boolean;
  dropTarget?: boolean;
  onToggleSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Plan>) => void;
  onRemove: (id: string) => void;
  duePresets: DuePreset[];
}

/** 工时时长枚举，与 seca-oa 的 workOvertimeOptions 完全一致；'01' 表示加班 1 小时 */
const DURATION_OPTIONS = ['01', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];

const durationLabel = (v: string) => (v === '01' ? '1h' : `${v}h`);

export default function PlanItem({
  plan,
  selected,
  dropTarget = false,
  onToggleSelect,
  onToggle,
  onUpdate,
  onRemove,
  duePresets,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(plan.title);
  const [note, setNote] = useState(plan.note ?? '');
  const [due, setDue] = useState<string | null>(plan.dueAt ?? null);
  const editRef = useRef<HTMLDivElement>(null);

  // 点击编辑框以外的区域才提交并退出编辑，避免点日期/标签按钮时因焦点变化误关闭
  useEffect(() => {
    if (!editing) return;
    const onDoc = (e: MouseEvent) => {
      if (editRef.current && !editRef.current.contains(e.target as Node)) {
        commitRef.current();
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const t = title.trim();
    if (!t) {
      setTitle(plan.title);
      return;
    }
    onUpdate(plan.id, {
      title: t,
      note: note.trim() || undefined,
      dueAt: due,
    });
  };

  const cancel = () => {
    setTitle(plan.title);
    setNote(plan.note ?? '');
    setDue(plan.dueAt ?? null);
    setEditing(false);
  };

  const commitRef = useRef(commit);
  commitRef.current = commit;

  const handleRemove = async () => {
    let ok = false;
    try {
      ok = await confirm(`确定删除「${plan.title}」吗？此操作不可撤销。`, {
        title: '删除计划',
        kind: 'warning',
      });
    } catch {
      ok = window.confirm(`确定删除「${plan.title}」吗？`);
    }
    if (ok) onRemove(plan.id);
  };

  return (
    <li
      data-plan-id={plan.id}
      className={`plan-item ${plan.done ? 'done' : ''} ${
        selected ? 'selected' : ''
      } ${dropTarget ? 'drop-target' : ''}`}
    >
      <input
        type="checkbox"
        className="pick"
        checked={selected}
        onChange={() => onToggleSelect(plan.id)}
        title="选择用于复制"
      />
      {editing ? (
        // 整块统一判断失焦：在标题和备注之间切换焦点不会退出编辑
        <div className="edit-box" ref={editRef}>
          <input
            className="edit-title"
            autoFocus
            value={title}
            placeholder="标题"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') cancel();
            }}
          />
          <input
            className="edit-note"
            placeholder="备注（可选）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') cancel();
            }}
          />
          <div className="edit-due">
            <span>截止时间</span>
            <DateTimePicker value={due} onChange={setDue} placeholder="设置截止时间" />
            <LabelDropdown
              value={due}
              anchorDate={plan.date}
              onChange={setDue}
              presets={duePresets}
            />
          </div>
        </div>
      ) : (
        <div
          className="plan-text"
          onDoubleClick={() => setEditing(true)}
          title="双击编辑：可修改标题和备注，回车保存，Esc 取消"
        >
          <div className="plan-title">
            <span className="plan-title-text">{plan.title}</span>
            <select
              className={`plan-duration ${plan.duration ? 'set' : ''}`}
              value={plan.duration ?? ''}
              onChange={(e) => onUpdate(plan.id, { duration: e.target.value || undefined })}
              onDoubleClick={(e) => e.stopPropagation()}
              title="工时时长（提交日报自动带入，复制选中时一并复制）"
            >
              <option value="">时长</option>
              {DURATION_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {durationLabel(v)}
                </option>
              ))}
            </select>
          </div>
          {plan.note && <div className="plan-note">{plan.note}</div>}
          <div className="plan-meta">
            添加于 {formatTime(plan.createdAt)}
            {plan.done && plan.completedAt && (
              <span> · 完成于 {formatTime(plan.completedAt)}</span>
            )}
            {!plan.done && plan.dueAt && (
              <span className={`due-badge lv-${dueStatus(plan.dueAt).level}`}>
                · 截止 {formatTime(plan.dueAt)}（{dueStatus(plan.dueAt).text}）
              </span>
            )}
          </div>
          <AttachmentList
            items={plan.attachments ?? []}
            onChange={(next) => onUpdate(plan.id, { attachments: next })}
          />
        </div>
      )}
      <button
        className={`done-toggle ${plan.done ? 'on' : ''}`}
        title={plan.done ? '标记未完成' : '标记完成'}
        onClick={() => onToggle(plan.id)}
      >
        {plan.done ? '✓' : ''}
      </button>
      <button className="del" title="删除" onClick={handleRemove}>
        ✕
      </button>
    </li>
  );
}
