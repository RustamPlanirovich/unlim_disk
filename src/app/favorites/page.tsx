"use client";

import { useEffect, useState, useCallback } from "react";
import { Star, StarOff, Folder, File as FileIcon, HardDrive, Menu, Download } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import { useRequireSection } from "@/hooks/useSectionAccess";
import { useNotification } from "@/contexts/NotificationContext";
import { getItemStreamUrl } from "@/lib/drive/types";
import type { DriveItem } from "@/lib/drive/types";
import styles from "./favorites.module.css";
import { formatSize as formatBytes } from "@/lib/files/formatters";

export default function FavoritesPage() {
  const [items, setItems] = useState<DriveItem[]>([]);
  const [disks, setDisks] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const { pushNotice } = useNotification();
  const router = useRouter();
  const { isAdmin } = useRequireSection('favorites');

  const fetchFavorites = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/favorites");
      const data = await res.json();
      setItems(data.items || []);
      setDisks(Array.isArray(data.disks) ? data.disks : []);
    } catch {
      pushNotice("Не удалось загрузить избранное", "error");
    }
    setLoading(false);
  }, [pushNotice]);

  useEffect(() => { fetchFavorites(); }, [fetchFavorites]);

  const removeFromFavorites = async (item: DriveItem) => {
    try {
      await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "remove",
          itemId: item.id,
          ...(item.groupId ? { groupId: item.groupId } : {}),
        }),
      });
      setItems(prev => prev.filter(i => !(i.id === item.id && i.groupId === item.groupId)));
      pushNotice(`"${item.type === "folder" ? item.name : item.filename}" убрано из избранного`, "success");
    } catch {
      pushNotice("Не удалось убрать из избранного", "error");
    }
  };

  const handleItemClick = (item: DriveItem) => {
    if (item.type === "folder") {
      const folderPath = item.path === "/" ? `/${item.name}` : `${item.path}/${item.name}`;
      // The disk too: the drive opens the default disk otherwise, where this
      // path may not exist.
      const diskParam = item.groupId !== undefined ? `&groupId=${encodeURIComponent(item.groupId)}` : "";
      router.push(`/?path=${encodeURIComponent(folderPath)}${diskParam}`);
    }
  };

  const formatDate = (ts: number) => {
    if (!ts) return "";
    const d = new Date(ts * 1000);
    return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  // Blank for folders, which have no size of their own.
  const formatSize = (bytes: number | null | undefined) => (bytes ? formatBytes(bytes) : "");

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['overlay']} onClick={() => setMobileMenuOpen(false)} />}

      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        activePage="favorites"
      />

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ""}`}>
        <div className={styles['header']}>
          <button className={styles['hamburger']} onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
            <Menu size={24} />
          </button>
          <div className={styles['title']}>
            <Star size={20} />
            <span>Избранное</span>
          </div>
        </div>

        <div className={styles['content']}>
          {loading ? (
            <div className={styles['empty']}>Загрузка...</div>
          ) : items.length === 0 ? (
            <div className={styles['empty']}>
              <Star size={48} opacity={0.3} />
              <p>Нет избранных элементов</p>
              <p className={styles['emptyHint']}>Нажмите ★ рядом с файлом или папкой, чтобы добавить в избранное</p>
              <Link href="/" className={styles['backLink']}>
                <HardDrive size={16} /> Перейти на диск
              </Link>
            </div>
          ) : (
            <div className={styles['list']}>
              {items.map(item => {
                const name = item.type === "folder" ? item.name! : item.filename!;
                return (
                  <div
                    key={`${item.groupId ?? ''}:${item.id}`}
                    className={styles['row']}
                    onClick={() => item.type === "folder" && handleItemClick(item)}
                    style={item.type === "folder" ? { cursor: "pointer" } : undefined}
                  >
                    <div className={styles['icon']}>
                      {item.type === "folder"
                        ? <Folder size={20} fill="currentColor" />
                        : <FileIcon size={20} />}
                    </div>
                    <div className={styles['info']}>
                      <div className={styles['name']}>{name}</div>
                      <div className={styles['meta']}>
                        {/* Диск показываем только когда их несколько: иначе одна и
                            та же метка на каждой строке ничего не сообщает. */}
                        {disks.length > 1 && item.groupId
                          ? `${disks.find(disk => disk.id === item.groupId)?.name ?? item.groupId} · `
                          : ""}
                        {item.path}
                        {item.type === "file" && item.size ? ` · ${formatSize(item.size)}` : ""}
                        {item.date ? ` · ${formatDate(item.date)}` : ""}
                      </div>
                    </div>
                    <div className={styles['actions']} onClick={e => e.stopPropagation()}>
                      {item.type === "file" && (
                        <a
                          className={styles['btnIcon']}
                          href={getItemStreamUrl(item, true)}
                          download={item.filename}
                          title="Скачать"
                        >
                          <Download size={16} />
                        </a>
                      )}
                      <button
                        className={styles['btnIconStar']}
                        onClick={() => removeFromFavorites(item)}
                        title="Убрать из избранного"
                      >
                        <StarOff size={16} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
