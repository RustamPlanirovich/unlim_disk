'use client';

import { useRef, useState, useCallback, useMemo } from 'react';
import type { DriveItem } from '@/lib/drive/types';

export function isAudioFile(item: DriveItem): boolean {
  if (item.mimeType?.startsWith('audio/')) return true;
  const ext = (item.filename || '').split('.').pop()?.toLowerCase();
  return ['mp3','wav','ogg','flac','aac','m4a','opus','weba','wma','aiff','aif','au','ra','mid','midi'].includes(ext || '');
}

export function formatAudioTime(secs: number) {
  if (!isFinite(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function useAudioPlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioVolume, setAudioVolume] = useState(1);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);

  const handleAudioTimeUpdate = useCallback(() => {
    if (audioRef.current) setAudioCurrentTime(audioRef.current.currentTime);
  }, []);

  const handleAudioLoadedMetadata = useCallback(() => {
    if (audioRef.current) {
      setAudioDuration(audioRef.current.duration);
      setAudioLoading(false);
    }
  }, []);

  const handleAudioEnded = useCallback(() => setAudioPlaying(false), []);

  // The element is the source of truth, not the state: it also stops on its
  // own (another tab grabbing audio focus, a decode error), and reading it keeps
  // this callback stable.
  //
  // `play()` returns a promise that rejects when playback cannot start — an
  // unsupported format, a stream that failed, or a pause() that arrived first.
  // It used to be ignored, so "playing" showed while nothing played and the
  // rejection surfaced as an unhandled error.
  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      setAudioPlaying(false);
      return;
    }
    audio.play()
      .then(() => setAudioPlaying(true))
      .catch((err: unknown) => {
        setAudioPlaying(false);
        setAudioLoading(false);
        // AbortError is a pause() or a new source overtaking this play(): expected.
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          console.warn('Audio playback failed to start', err);
        }
      });
  }, []);

  const handleAudioSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const t = parseFloat(e.target.value);
    setAudioCurrentTime(t);
    if (audioRef.current) audioRef.current.currentTime = t;
  }, []);

  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const v = parseFloat(e.target.value);
    setAudioVolume(v);
    if (audioRef.current) { audioRef.current.volume = v; audioRef.current.muted = v === 0; }
    setAudioMuted(v === 0);
  }, []);

  const toggleMute = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !audio.muted;
    audio.muted = next;
    setAudioMuted(next);
  }, []);

  const skipBy = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + seconds));
  }, []);

  const resetAudio = useCallback(() => {
    if (audioRef.current) { audioRef.current.pause(); audioRef.current.src = ''; }
    setAudioPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
  }, []);

  // One object per change of state rather than per render: consumers that
  // depend on it (the viewer's close handler, and the keyboard listener built on
  // that) were torn down and re-attached on every render of the drive page.
  return useMemo(() => ({
    audioRef,
    audioPlaying,
    audioDuration,
    audioCurrentTime,
    audioVolume,
    audioMuted,
    audioLoading,
    setAudioLoading,
    handleAudioTimeUpdate,
    handleAudioLoadedMetadata,
    handleAudioEnded,
    togglePlayPause,
    handleAudioSeek,
    handleVolumeChange,
    toggleMute,
    skipBy,
    resetAudio,
  }), [
    audioPlaying, audioDuration, audioCurrentTime, audioVolume, audioMuted, audioLoading,
    handleAudioTimeUpdate, handleAudioLoadedMetadata, handleAudioEnded, togglePlayPause,
    handleAudioSeek, handleVolumeChange, toggleMute, skipBy, resetAudio,
  ]);
}
