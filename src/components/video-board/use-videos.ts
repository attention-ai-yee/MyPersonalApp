import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { loadBridgeConfig } from '@/db/bridge-client';
import { fetchVideoBoard, VideoError, type VideoBoard } from '@/db/video-board';

type Result = { board: VideoBoard | null; refreshing: boolean; pairing: boolean; error: string };
const blank: Result = { board: null, refreshing: true, pairing: false, error: '' };

// No disk cache. Never expose another session's metrics on blur, logout or expiry.
export function useVideos() {
  const [result, set] = useState<Result>(blank);
  const reload = useRef<() => void>(() => {});
  useFocusEffect(
    useCallback(() => {
      let alive = true,
        visible = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
      let current: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
      let previousPairing = '';
      function clear() {
        current?.abort();
        current = undefined;
        clearTimeout(timer);
        previousPairing = '';
        set(blank);
      }
      async function refresh() {
        if (!alive || !visible || current) return;
        const ctl = new AbortController();
        current = ctl;
        const valid = () => alive && visible && current === ctl;
        set((p) => ({ ...p, refreshing: true }));
        timer = setTimeout(() => {
          if (!valid()) return;
          ctl.abort();
          current = undefined;
          set((p) => ({ ...p, refreshing: false, error: '看板连接超时，请检查网络后重试。' }));
        }, 15000);
        try {
          const cfg = await loadBridgeConfig();
          if (!valid()) return;
          if (previousPairing !== cfg.token) set(blank);
          previousPairing = cfg.token;
          const b = await fetchVideoBoard(cfg, ctl.signal);
          if (valid()) set({ board: b, refreshing: false, pairing: false, error: '' });
        } catch (e) {
          if (!valid()) return;
          const ex = e instanceof VideoError ? e : new VideoError('网络连接异常，请稍后再试。');
          set((p) => ({
            board: ex.pairing ? null : p.board,
            refreshing: false,
            pairing: ex.pairing,
            error: ex.message,
          }));
        } finally {
          if (current === ctl) {
            clearTimeout(timer);
            current = undefined;
          }
        }
      }
      reload.current = () => void refresh();
      const sub = AppState.addEventListener('change', (s) => {
        visible = s === 'active';
        if (!visible) clear();
        else void refresh();
      });
      const periodic = setInterval(() => void refresh(), 180000);
      void refresh();
      return () => {
        alive = false;
        sub.remove();
        clearInterval(periodic);
        clear();
        reload.current = () => {};
      };
    }, [])
  );
  return { ...result, refresh: () => reload.current() };
}
