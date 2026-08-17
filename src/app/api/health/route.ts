import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getAccessProfile } from '@/lib/auth/access';
import { getBotToken, getNotifyChatId, isBotReceiverEnabled } from '@/lib/settings/storage';
import { getStateDb } from '@/lib/state/db';
import { getTelegramSessionString } from '@/lib/telegram/sessionStorage';
import { createLogger } from '@/lib/logger';
import { dataPath, getDataDir } from '@/lib/paths';

export const dynamic = 'force-dynamic';

const logger = createLogger('health');
const STATE_FILE = dataPath('bot-receiver-state.json');

type CheckStatus = 'ok' | 'degraded' | 'down';

interface Check {
  status: CheckStatus;
  detail?: string;
}

function getBotReceiverStatus(): { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean } {
  const configured = !!getBotToken();
  let offset: number | null = null;
  let stateFileExists = false;

  if (fs.existsSync(STATE_FILE)) {
    stateFileExists = true;
    try {
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as { offset?: number };
      offset = typeof state.offset === 'number' ? state.offset : null;
    } catch {
      // unreadable state file
    }
  }

  return { enabled: isBotReceiverEnabled(), configured, offset, stateFileExists };
}

function getNotificationStatus(): { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean } {
  const botToken = getBotToken();
  const chatId = getNotifyChatId();
  return {
    configured: !!botToken && !!chatId,
    botTokenPresent: !!botToken,
    chatIdPresent: !!chatId,
  };
}

/**
 * Can we actually read the state database? This is what distinguishes "the
 * process is up" from "the process can serve requests" — a locked or corrupted
 * SQLite file leaves the HTTP server perfectly responsive.
 */
function checkDatabase(): Check {
  try {
    getStateDb().prepare('SELECT 1').get();
    return { status: 'ok' };
  } catch (error) {
    return { status: 'down', detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Telegram sessions available to serve file operations. Deliberately does not
 * touch the network: this endpoint is polled by monitoring, and a request to
 * Telegram on every poll would itself invite rate limiting.
 */
function checkTelegramSessions(): Check & { total: number; usable: number } {
  try {
    const rows = getStateDb()
      .prepare("SELECT status, flooded_until FROM telegram_sessions")
      .all() as Array<{ status: string; flooded_until: number }>;

    const now = Date.now();
    const usable = rows.filter(row => row.status === 'active' && (row.flooded_until ?? 0) < now).length;

    if (rows.length === 0) {
      // The pool imports the session configured in the env / session file on its
      // first use, so an empty table right after a restart is expected rather
      // than a fault. Only report down when there is nothing to import either.
      if (getTelegramSessionString()) {
        return { status: 'ok', total: 1, usable: 1, detail: 'Session configured, pool not initialised yet' };
      }
      return { status: 'down', total: 0, usable: 0, detail: 'No Telegram sessions configured' };
    }
    if (usable === 0) {
      return { status: 'degraded', total: rows.length, usable, detail: 'All sessions flooded or paused' };
    }
    return { status: 'ok', total: rows.length, usable };
  } catch (error) {
    return { status: 'down', total: 0, usable: 0, detail: error instanceof Error ? error.message : String(error) };
  }
}

function worstStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes('down')) return 'down';
  if (statuses.includes('degraded')) return 'degraded';
  return 'ok';
}

export async function GET(req: NextRequest) {
  const database = checkDatabase();
  const telegram = checkTelegramSessions();

  const status = worstStatus([database.status, telegram.status]);
  const healthy = status === 'ok';

  if (!healthy) {
    logger.warn('Health check not ok', { status, database: database.detail, telegram: telegram.detail });
  }

  const summary = {
    healthy,
    status,
    uptimeSeconds: Math.round(process.uptime()),
    checkedAt: new Date().toISOString(),
  };

  // The endpoint is reachable without a session so uptime monitoring can use
  // it, but the diagnostic detail — session counts, error text, whether a bot
  // token is configured — is only for admins.
  const profile = await getAccessProfile(req);
  const body = profile?.role === 'admin'
    ? {
        ...summary,
        checks: { database, telegram },
        botReceiver: getBotReceiverStatus(),
        notifications: getNotificationStatus(),
        // Surfacing the resolved state directory makes the "app came up on an
        // empty database" failure mode diagnosable without shell access.
        dataDir: getDataDir(),
        cwd: process.cwd(),
      }
    : summary;

  return NextResponse.json(
    body,
    {
      // 'down' returns 503 so an uptime monitor or load balancer reacts without
      // having to parse the body. 'degraded' stays 200: the app still serves.
      status: status === 'down' ? 503 : 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
