import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { loadBridgeConfig } from '@/db/bridge-client';
import { BoardError, fetchBoard, type Bundle } from '@/db/quant-board';

type Result = { bundle: Bundle | null; error: string; pairing: boolean; refreshing: boolean };
const fresh: Result = { bundle: null, error: '', pairing: false, refreshing: true };

// Screen-local data only. Release the snapshot and cancel pending requests on blur/background.
export function useBoard() {
  const [result, setResult] = useState(fresh);
  const reload = useRef(() => {});
  useFocusEffect(
    useCallback(() => {
      let active = true;
      let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
      let current: AbortController | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      function clear() {
        clearTimeout(timer);
        current?.abort();
        current = null;
        setResult(fresh);
      }
      async function load(quiet = false) {
        if (!active || !foreground || current) return;
        const request = new AbortController();
        current = request;
        if (!quiet) setResult((previous) => ({ ...previous, refreshing: true }));
        const stillHere = () => active && foreground && request === current;
        timer = setTimeout(() => {
          if (!stillHere()) return;
          request.abort();
          current = null;
          setResult((p) => ({ ...p, refreshing: false, error: '连接超时，请检查网络后刷新。' }));
        }, 15000);
        try {
          const cfg = await loadBridgeConfig();
          if (!stillHere()) return;
          const bundle = await fetchBoard(cfg, request.signal);
          if (stillHere()) setResult({ bundle, error: '', pairing: false, refreshing: false });
        } catch (error) {
          if (!stillHere()) return;
          const e = error instanceof BoardError ? error : new BoardError('暂时无法读取看板，请稍后再试。');
          setResult((p) => ({
            bundle: e.pairing ? null : p.bundle,
            error: e.message,
            pairing: e.pairing,
            refreshing: false,
          }));
        } finally {
          if (request === current) {
            clearTimeout(timer);
            current = null;
          }
        }
      }
      reload.current = () => {
        void load();
      };
      const sub = AppState.addEventListener('change', (state) => {
        foreground = state === 'active';
        if (foreground) void load();
        else clear();
      });
      const interval = setInterval(() => {
        void load(true);
      }, 60000);
      void load();
      return () => {
        active = false;
        sub.remove();
        clearInterval(interval);
        clear();
        reload.current = () => {};
      };
    }, []),
  );
  return { ...result, refresh: () => reload.current() };
}
