import { randomUUID } from 'crypto';
import { getStateDb } from './db';

const LEASE_TTL_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 5_000;

export class WorkerLease {
  private readonly holderId = randomUUID();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private held = false;

  constructor(private readonly name: string) {}

  /** Returns true if this instance acquired the lease. */
  acquire(): boolean {
    const db = getStateDb();
    const now = Date.now();
    const expiresAt = now + LEASE_TTL_MS;

    const result = db.transaction(() => {
      // Evict expired lease first
      db.prepare(`DELETE FROM worker_leases WHERE name = ? AND expires_at < ?`).run(this.name, now);
      const r = db.prepare(`
        INSERT OR IGNORE INTO worker_leases (name, holder_id, acquired_at, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(this.name, this.holderId, now, expiresAt);
      return r.changes > 0;
    })();

    if (result) {
      this.held = true;
      this.startHeartbeat();
    }
    return result;
  }

  release(): void {
    this.stopHeartbeat();
    if (!this.held) return;
    getStateDb()
      .prepare(`DELETE FROM worker_leases WHERE name = ? AND holder_id = ?`)
      .run(this.name, this.holderId);
    this.held = false;
  }

  isHeld(): boolean {
    return this.held;
  }

  private renew(): void {
    if (!this.held) return;
    const db = getStateDb();
    const result = db.prepare(`
      UPDATE worker_leases SET expires_at = ? WHERE name = ? AND holder_id = ?
    `).run(Date.now() + LEASE_TTL_MS, this.name, this.holderId);
    if (result.changes === 0) {
      // Lost the lease (e.g. DB replaced under us)
      this.held = false;
      this.stopHeartbeat();
    }
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => this.renew(), HEARTBEAT_INTERVAL_MS);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
