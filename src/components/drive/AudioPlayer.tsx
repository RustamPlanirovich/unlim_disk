'use client';

import { Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Music, Download } from 'lucide-react';
import type { DriveItem } from '@/lib/drive/types';
import { getItemStreamUrl } from '@/lib/drive/types';
import { formatAudioTime } from '@/hooks/useAudioPlayer';
import styles from '@/app/page.module.css';

interface AudioPlayerProps {
  item: DriveItem;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  audioPlaying: boolean;
  audioDuration: number;
  audioCurrentTime: number;
  audioVolume: number;
  audioMuted: boolean;
  audioLoading: boolean;
  setAudioLoading: (v: boolean) => void;
  onTimeUpdate: () => void;
  onLoadedMetadata: () => void;
  onEnded: () => void;
  onTogglePlayPause: () => void;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onVolumeChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onToggleMute: () => void;
  onSkip: (seconds: number) => void;
}

export default function AudioPlayer({
  item, audioRef, audioPlaying, audioDuration, audioCurrentTime, audioVolume, audioMuted,
  audioLoading, setAudioLoading, onTimeUpdate, onLoadedMetadata, onEnded,
  onTogglePlayPause, onSeek, onVolumeChange, onToggleMute, onSkip,
}: AudioPlayerProps) {
  return (
    <div className={styles['audioPlayerBody']}>
      <audio
        ref={audioRef}
        src={getItemStreamUrl(item)}
        onTimeUpdate={onTimeUpdate}
        onLoadedMetadata={onLoadedMetadata}
        onEnded={onEnded}
        onWaiting={() => setAudioLoading(true)}
        onCanPlay={() => setAudioLoading(false)}
        preload="metadata"
      />

      <div className={styles['audioOrb']}>
        <div className={`${styles['audioOrbInner']} ${audioPlaying ? styles['audioOrbPulse'] : ''}`}>
          <Music size={40} className={styles['audioMusicIcon']} aria-hidden="true" />
        </div>
      </div>

      <div className={styles['audioTrackTitle']}>{item.filename}</div>
      {item.author && (
        <div className={styles['audioTrackArtist']}>{item.author}{item.year ? ` · ${item.year}` : ''}</div>
      )}

      <div className={styles['audioSeekRow']}>
        <span className={styles['audioTime']}>{formatAudioTime(audioCurrentTime)}</span>
        <input
          type="range"
          className={styles['audioSeekBar']}
          min={0}
          max={audioDuration || 0}
          step={0.5}
          value={audioCurrentTime}
          onChange={onSeek}
          aria-label="Позиция воспроизведения"
          aria-valuetext={`${formatAudioTime(audioCurrentTime)} из ${formatAudioTime(audioDuration)}`}
        />
        <span className={styles['audioTime']}>{formatAudioTime(audioDuration)}</span>
      </div>

      <div className={styles['audioControls']}>
        <button className={styles['audioSkipBtn']} onClick={() => onSkip(-10)} title="Назад на 10 с" aria-label="Назад на 10 с">
          <SkipBack size={22} />
          <span className={styles['audioSkipLabel']}>10</span>
        </button>
        <button
          className={styles['audioPlayBtn']}
          onClick={onTogglePlayPause}
          title={audioPlaying ? 'Пауза' : 'Воспроизвести'}
          aria-label={audioPlaying ? 'Пауза' : 'Воспроизвести'}
        >
          {audioLoading
            ? <span className={styles['audioSpinner']} />
            : audioPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />
          }
        </button>
        <button className={styles['audioSkipBtn']} onClick={() => onSkip(10)} title="Вперёд на 10 с" aria-label="Вперёд на 10 с">
          <SkipForward size={22} />
          <span className={styles['audioSkipLabel']}>10</span>
        </button>
      </div>

      <div className={styles['audioVolumeRow']}>
        <button
          className={styles['audioMuteBtn']}
          onClick={onToggleMute}
          title={audioMuted || audioVolume === 0 ? 'Включить звук' : 'Выключить звук'}
          aria-label={audioMuted || audioVolume === 0 ? 'Включить звук' : 'Выключить звук'}
        >
          {audioMuted || audioVolume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <input
          type="range"
          className={styles['audioVolumeBar']}
          min={0}
          max={1}
          step={0.01}
          value={audioMuted ? 0 : audioVolume}
          onChange={onVolumeChange}
          aria-label="Громкость"
        />
      </div>

      <a
        href={getItemStreamUrl(item, true)}
        download={item.filename}
        className={styles['audioDownloadLink']}
      >
        <Download size={14} /> Скачать
      </a>
    </div>
  );
}
