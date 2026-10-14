"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Trash2, RotateCcw, X, Folder, File as FileIcon, HardDrive, Menu,
} from "lucide-react";
import Link from "next/link";
import Sidebar from "@/components/Sidebar";
import { useNotification } from "@/contexts/NotificationContext";
import styles from "./trash.module.css";
import { formatSize as formatBytes, pluralRu } from "@/lib/files/formatters";

interface TrashItem {
  id: number;
  type: "file" | "folder";
  name: string;
  path: string;
  size: number | null;
  mimeType: string | null;
  date: number;
  deletedAt: number;
  daysLeft: number;
}

export default function TrashPage() {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // The disk whose trash is shown. Empty until the server names its default:
  // restore and purge act on ids, and an id means nothing without its disk.
  const [groupId, setGroupId] = useState("");
  const [disks, setDisks] = useState<Array<{ id: string; name: string }>>([]);
  const { pushNotice } = useNotification();

  const fetchTrash = useCallback(async (disk: string) => {
    setLoading(true);
    try {
      const query = disk !== "" ? `?groupId=${encodeURIComponent(disk)}` : "";
      const res = await fetch(`/api/trash${query}`);
      if (!res.ok) throw new Error();
      const data = await res.json() as {
        items?: TrashItem[];
        disks?: Array<{ id: string; name: string }>;
        groupId?: string;
      };
      setItems(data.items ?? []);
      setDisks(data.disks ?? []);
      if (data.groupId !== undefined) setGroupId(data.groupId);
      setSelected(new Set());
    } catch {
      pushNotice("Не удалось загрузить корзину", "error");
    }
    setLoading(false);
  }, [pushNotice]);

  useEffect(() => { fetchTrash(""); }, [fetchTrash]);

  const toggleSelect = (id: number) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const restore = async (ids: number[]) => {
    try {
      const res = await fetch("/api/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore", ids, groupId }),
      });
      if (!res.ok) throw new Error();
      setItems(prev => prev.filter(i => !ids.includes(i.id)));
      setSelected(prev => { const n = new Set(prev); ids.forEach(id => n.delete(id)); return n; });
      pushNotice(`${ids.length} ${pluralRu(ids.length, ['элемент', 'элемента', 'элементов'])} восстановлено`, "success");
    } catch {
      pushNotice("Не удалось восстановить", "error");
    }
  };

  const purge = async (ids: number[]) => {
    const label = ids.length === items.length ? "всю корзину" : `${ids.length} ${pluralRu(ids.length, ['элемент', 'элемента', 'элементов'])}`;
    if (!confirm(`Удалить ${label} навсегда? Это действие необратимо.`)) return;
    try {
      const res = await fetch("/api/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "purge", ids, groupId }),
      });
      if (!res.ok) throw new Error();
      setItems(prev => prev.filter(i => !ids.includes(i.id)));
      setSelected(prev => { const n = new Set(prev); ids.forEach(id => n.delete(id)); return n; });
      pushNotice(`${ids.length} ${pluralRu(ids.length, ['элемент', 'элемента', 'элементов'])} удалено навсегда`, "success");
    } catch {
      pushNotice("Не удалось удалить", "error");
    }
  };

  const formatDate = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  // Blank for folders, which have no size of their own.
  const formatSize = (bytes: number | null) => (bytes ? formatBytes(bytes) : "");

  const selectedIds = Array.from(selected);
  const allSelected = items.length > 0 && selected.size === items.length;

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['overlay']} onClick={() => setMobileMenuOpen(false)} />}

      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
      />

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ""}`}>
        <div className={styles['header']}>
          <button className={styles['hamburger']} onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
            <Menu size={24} />
          </button>
          <div className={styles['title']}>
            <Trash2 size={20} />
            <span>Корзина</span>
          </div>
          <div className={styles['headerActions']}>
            {/* Только при нескольких дисках: с одним выбирать нечего. */}
            {disks.length > 1 && (
              <select
                className={styles['diskSelect']}
                value={groupId}
                onChange={e => { setGroupId(e.target.value); fetchTrash(e.target.value); }}
                aria-label="Диск"
              >
                {disks.map(disk => (
                  <option key={disk.id} value={disk.id}>{disk.name}</option>
                ))}
              </select>
            )}
            {items.length > 0 && (
              <>
                <button className={styles['btnSecondary']} onClick={() => restore(items.map(i => i.id))}>
                  <RotateCcw size={16} /> Восстановить всё
                </button>
                <button className={styles['btnDanger']} onClick={() => purge(items.map(i => i.id))}>
                  <Trash2 size={16} /> Очистить корзину
                </button>
              </>
            )}
          </div>
        </div>

        <div className={styles['content']}>
          {loading ? (
            <div className={styles['empty']}>Загрузка...</div>
          ) : items.length === 0 ? (
            <div className={styles['empty']}>
              <Trash2 size={48} opacity={0.3} />
              <p>Корзина пуста</p>
              <Link href="/" className={styles['backLink']}>
                <HardDrive size={16} /> Перейти на диск
              </Link>
            </div>
          ) : (
            <>
              <div className={styles['toolbar']}>
                <label className={styles['selectAll']}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() => allSelected ? setSelected(new Set()) : setSelected(new Set(items.map(i => i.id)))}
                  />
                  Выбрать все ({items.length})
                </label>
                {selectedIds.length > 0 && (
                  <div className={styles['bulkActions']}>
                    <span className={styles['selectedCount']}>{selectedIds.length} выбрано</span>
                    <button className={styles['btnSecondary']} onClick={() => restore(selectedIds)}>
                      <RotateCcw size={14} /> Восстановить
                    </button>
                    <button className={styles['btnDanger']} onClick={() => purge(selectedIds)}>
                      <Trash2 size={14} /> Удалить навсегда
                    </button>
                    <button className={styles['btnIcon']} onClick={() => setSelected(new Set())} title="Снять выделение">
                      <X size={16} />
                    </button>
                  </div>
                )}
              </div>

              <div className={styles['list']}>
                {items.map(item => (
                  <div key={item.id} className={`${styles['row']} ${selected.has(item.id) ? styles['rowSelected'] : ""}`}>
                    <input
                      type="checkbox"
                      className={styles['checkbox']}
                      checked={selected.has(item.id)}
                      onChange={() => toggleSelect(item.id)}
                    />
                    <div className={styles['icon']}>
                      {item.type === "folder" ? <Folder size={20} fill="currentColor" /> : <FileIcon size={20} />}
                    </div>
                    <div className={styles['info']}>
                      <div className={styles['name']}>{item.name}</div>
                      <div className={styles['meta']}>
                        {item.path} · удалён {formatDate(item.deletedAt)}
                        {item.size ? ` · ${formatSize(item.size)}` : ""}
                      </div>
                    </div>
                    <div className={`${styles['daysLeft']} ${item.daysLeft <= 3 ? styles['daysLeftUrgent'] : ""}`}>
                      {item.daysLeft} дн.
                    </div>
                    <div className={styles['actions']}>
                      <button className={styles['btnIcon']} onClick={() => restore([item.id])} title="Восстановить">
                        <RotateCcw size={16} />
                      </button>
                      <button className={styles['btnIconDanger']} onClick={() => purge([item.id])} title="Удалить навсегда">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
