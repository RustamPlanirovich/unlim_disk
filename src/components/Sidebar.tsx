"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  HardDrive, BookOpen, Shield, Settings, X, ChevronLeft,
  ChevronRight as ChevronRightIcon, ChevronDown, CheckCircle2, Loader2, Trash2, Star,
  Sparkles, Library, FolderLock, LogOut,
} from "lucide-react";
import { useBackupStatus } from "@/hooks/useBackupStatus";
import { useSectionAccess } from "@/hooks/useSectionAccess";
import { useNotification } from "@/contexts/NotificationContext";
import { useUpload } from "@/contexts/UploadContext";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import type { GroupConfig } from "@/lib/groups/types";
import styles from "./Sidebar.module.css";

/** How long signing out waits for unfinished uploads to be cleaned up. */
const CANCEL_UPLOADS_TIMEOUT_MS = 5000;

interface SidebarProps {
  collapsed: boolean;
  onCollapse: (v: boolean) => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
  // My Drive specific
  groups?: GroupConfig[];
  activeGroupId?: string;
  groupsOpen?: boolean;
  onGroupsOpen?: (v: boolean) => void;
  onSwitchGroup?: (id: string) => void;
  // active page override (for pages that don't use router)
  activePage?: "drive" | "books" | "collections" | "aiAnalytics" | "backup" | "settings" | "favorites" | "personal";
}

export default function Sidebar({
  collapsed,
  onCollapse,
  mobileOpen,
  onMobileClose,
  groups = [],
  activeGroupId,
  groupsOpen = false,
  onGroupsOpen,
  onSwitchGroup,
  activePage,
}: SidebarProps) {
  const pathname = usePathname();
  const backup = useBackupStatus(5000, activePage !== "backup");
  const isRunning = backup.status === "running";
  const { isAdmin, can } = useSectionAccess();
  const { pushNotice } = useNotification();
  const { uploadQueue, cancelAllUploads } = useUpload();
  const hasActiveUploads = uploadQueue.some(item => item.status === "pending" || item.status === "uploading");
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const isActive = (page: "drive" | "books" | "collections" | "aiAnalytics" | "backup" | "settings" | "trash" | "favorites" | "personal") => {
    if (activePage) return activePage === page;
    if (page === "drive") return pathname === "/";
    if (page === "books") return pathname === "/books";
    if (page === "collections") return pathname === "/books/collections";
    if (page === "aiAnalytics") return pathname === "/books/analytics";
    if (page === "backup") return pathname === "/backup";
    if (page === "settings") return pathname === "/settings";
    if (page === "trash") return pathname === "/trash";
    if (page === "favorites") return pathname === "/favorites";
    if (page === "personal") return pathname === "/my" || pathname.startsWith("/my/");
    return false;
  };

  // Signs this browser out and nothing else. Not `/api/logout`: that one unlinks
  // the server's Telegram session, i.e. the disk itself, for everybody.
  const logout = async () => {
    setLogoutConfirmOpen(false);
    setLoggingOut(true);
    try {
      // Before the cookie goes: removing the uploaded parts needs the session.
      // The request is out by then, so a slow Telegram need not hold the user up.
      await Promise.race([
        cancelAllUploads(),
        new Promise(resolve => setTimeout(resolve, CANCEL_UPLOADS_TIMEOUT_MS)),
      ]);
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      if (!res.ok) throw new Error(`Logout failed (${res.status})`);
      const state = await fetch("/api/auth").then(r => r.json());
      if (state.authenticated) {
        // LOCAL_ADMIN_BYPASS: /setup would send the user straight back here.
        pushNotice("На этом компьютере вход выполняется автоматически, без пароля", "info");
        setLoggingOut(false);
        return;
      }
      // A full page load rather than the router, so no data of this account
      // stays in memory for whoever signs in next.
      window.location.replace("/setup");
    } catch {
      pushNotice("Не удалось выйти. Проверьте соединение и попробуйте снова", "error");
      setLoggingOut(false);
    }
  };

  const activeGroup = groups.find(g => g.id === activeGroupId) ?? groups.find(g => g.role === "active");

  // A collapsed sidebar shows icons only, which left every link without an
  // accessible name — a screen reader announced a row of bare "link"s.
  const iconOnlyLabel = (label: string) => (collapsed ? { "aria-label": label, title: label } : {});

  return (
    <>
      {mobileOpen && (
        <div className={styles['mobileOverlay']} onClick={onMobileClose} />
      )}
      <div className={`${styles['sidebar']} ${collapsed ? styles['collapsed'] : ""} ${mobileOpen ? styles['mobileOpen'] : ""}`}>
        <button className={styles['mobileCloseBtn']} onClick={onMobileClose} aria-label="Закрыть меню">
          <X size={24} />
        </button>

        <div className={styles['brand']}>
          {!collapsed && (
            <>
              <HardDrive className={styles['brandIcon']} size={24} />
              <span>UnlimiDrive</span>
            </>
          )}
          {collapsed && <HardDrive className={styles['brandIcon']} size={24} />}
          <button
            className={styles['collapseBtn']}
            onClick={() => onCollapse(!collapsed)}
            title={collapsed ? "Развернуть" : "Свернуть"}
            aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronRightIcon size={18} /> : <ChevronLeft size={18} />}
          </button>
        </div>

        <div className={styles['nav']}>
          {can("drive") && (
            <Link href="/" className={`${styles['navItem']} ${isActive("drive") ? styles['active'] : ""}`} {...iconOnlyLabel("Мой диск")}>
              <HardDrive size={18} />
              {!collapsed && <span>Мой диск</span>}
            </Link>
          )}
          {/* Only for user accounts: personal storage is refused to an admin
              session on purpose — an admin manages these files through the drive,
              where the personal root is visible like any other folder. Offering
              the tab to an admin only leads to a page that explains it cannot
              serve them. */}
          {isAdmin === false && can("personal") && (
            <Link href="/my" className={`${styles['navItem']} ${isActive("personal") ? styles['active'] : ""}`} {...iconOnlyLabel("Мои файлы")}>
              <FolderLock size={18} />
              {!collapsed && <span>Мои файлы</span>}
            </Link>
          )}
          {can("books") && (
            <Link href="/books" className={`${styles['navItem']} ${isActive("books") ? styles['active'] : ""}`} {...iconOnlyLabel("Библиотека")}>
              <BookOpen size={18} />
              {!collapsed && <span>Библиотека</span>}
            </Link>
          )}
          {can("books") && (
            <Link href="/books/collections" className={`${styles['navItem']} ${isActive("collections") ? styles['active'] : ""}`} {...iconOnlyLabel("Подборки")}>
              <Library size={18} />
              {!collapsed && <span>Подборки</span>}
            </Link>
          )}
          {isAdmin && (
            <>
              <Link href="/books/analytics" className={`${styles['navItem']} ${isActive("aiAnalytics") ? styles['active'] : ""}`} {...iconOnlyLabel("AI-аналитика")}>
                <Sparkles size={18} />
                {!collapsed && <span>AI-аналитика</span>}
              </Link>
              <Link href="/backup" className={`${styles['navItem']} ${isActive("backup") ? styles['active'] : ""}`} {...iconOnlyLabel("Бэкап")}>
                <Shield size={18} />
                {!collapsed && <span>Бэкап</span>}
                {isRunning && (
                  <span className={styles['backupBadge']} title="Идёт резервное копирование" role="img" aria-label="Идёт резервное копирование">
                    <Loader2 size={13} className={styles['spin']} />
                  </span>
                )}
              </Link>
              <Link href="/settings" className={`${styles['navItem']} ${isActive("settings") ? styles['active'] : ""}`} {...iconOnlyLabel("Настройки")}>
                <Settings size={18} />
                {!collapsed && <span>Настройки</span>}
              </Link>
              <Link href="/trash" className={`${styles['navItem']} ${isActive("trash") ? styles['active'] : ""}`} {...iconOnlyLabel("Корзина")}>
                <Trash2 size={18} />
                {!collapsed && <span>Корзина</span>}
              </Link>
            </>
          )}
          {can("favorites") && (
            <Link href="/favorites" className={`${styles['navItem']} ${isActive("favorites") ? styles['active'] : ""}`} {...iconOnlyLabel("Избранное")}>
              <Star size={18} />
              {!collapsed && <span>Избранное</span>}
            </Link>
          )}

          {!collapsed && groups.length > 0 && onSwitchGroup && (
            <div className={styles['groupSwitcher']}>
              <button
                className={styles['groupSwitcherBtn']}
                onClick={() => onGroupsOpen?.(!groupsOpen)}
                aria-expanded={groupsOpen === true}
                aria-label={`Диск: ${activeGroup?.name ?? "нет активной группы"}. Выбрать другой диск`}
              >
                <HardDrive size={15} />
                <span className={styles['groupSwitcherName']}>{activeGroup?.name || "Нет активной группы"}</span>
                <ChevronDown size={14} className={groupsOpen ? styles['groupChevronOpen'] : ""} />
              </button>
              {groupsOpen && (
                <div className={styles['groupDropdown']}>
                  {groups.map(g => (
                    <button
                      key={g.id}
                      className={`${styles['groupDropdownItem']} ${g.id === activeGroupId || (!activeGroupId && g.role === "active") ? styles['groupDropdownActive'] : ""} ${g.isUploadBlocked ? styles['groupDropdownBlocked'] : g.isNearLimit ? styles['groupDropdownWarn'] : ""}`}
                      onClick={() => g.id !== activeGroupId && onSwitchGroup(g.id)}
                      title={g.isUploadBlocked ? "Группа заполнена: загрузка запрещена" : g.isNearLimit ? "Осталось меньше 20 ГБ до лимита" : undefined}
                    >
                      <span className={styles['groupDropdownName']}>
                        {g.name}
                        {g.isUploadBlocked && <small>Заполнена</small>}
                        {!g.isUploadBlocked && g.isNearLimit && <small>Меньше 20 ГБ</small>}
                      </span>
                      {(g.id === activeGroupId || (!activeGroupId && g.role === "active")) && <CheckCircle2 size={14} />}
                      {g.role === "backup" && g.id !== activeGroupId && <Shield size={14} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className={styles['footer']}>
          <button
            type="button"
            className={`${styles['navItem']} ${styles['navButton']}`}
            onClick={() => { if (hasActiveUploads) setLogoutConfirmOpen(true); else void logout(); }}
            disabled={loggingOut}
            {...iconOnlyLabel("Выйти")}
          >
            {loggingOut ? <Loader2 size={18} className={styles['spin']} /> : <LogOut size={18} />}
            {!collapsed && <span>Выйти</span>}
          </button>
        </div>
      </div>
      {logoutConfirmOpen && (
        <ConfirmDialog
          title="Выйти во время загрузки?"
          message="Файлы ещё загружаются. Если выйти сейчас, незаконченные загрузки отменятся."
          confirmLabel="Выйти"
          danger
          onConfirm={() => { void logout(); }}
          onClose={() => setLogoutConfirmOpen(false)}
        />
      )}
    </>
  );
}
