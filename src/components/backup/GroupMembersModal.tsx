'use client';

import { useEffect, useState } from 'react';
import { X, Loader2 } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

interface Member {
  id: string;
  name: string;
  role: string;
}

interface GroupMembersModalProps {
  groupId: string | null;
  groupName: string;
  onClose: () => void;
}

export default function GroupMembersModal({ groupId, groupName, onClose }: GroupMembersModalProps) {
  const [members, setMembers] = useState<Member[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!groupId) return;
    setLoading(true);
    setError('');
    setMembers([]);
    fetch(`/api/groups/${encodeURIComponent(groupId)}/members`)
      .then(r => r.json())
      .then(data => {
        if (data.error) throw new Error(data.error);
        setMembers(data.members);
        setTotal(data.total);
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [groupId]);

  if (!groupId) return null;

  return (
    <div className={styles['modalOverlay']} onClick={onClose}>
      <div className={styles['modal']} onClick={e => e.stopPropagation()}>
        <div className={styles['modalHeader']}>
          <h3>Участники — {groupName} ({total})</h3>
          <button className={styles['iconBtn']} onClick={onClose}><X size={18} /></button>
        </div>
        <div className={styles['modalBody']}>
          {loading && <div className={styles['centered']}><Loader2 size={20} className={styles['spin']} /></div>}
          {error && <p className={styles['errorText']}>{error}</p>}
          {!loading && !error && members.map(m => (
            <div key={m.id} className={styles['fileRow']}>
              <span className={styles['fileName']}>{m.name}</span>
              <span className={styles['fileReason']}>{m.role}</span>
            </div>
          ))}
          {!loading && !error && members.length === 0 && <p className={styles['empty']}>Нет участников.</p>}
        </div>
      </div>
    </div>
  );
}
