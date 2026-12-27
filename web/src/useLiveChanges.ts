import { useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';

// Several changes in a row lead to one refresh, which keeps well below the admin API's rate limit.
const REFRESH_DELAY_MS = 2_000;

// The client reuses a channel that is still closing, so a new one has to wait for the old one.
let closing: Promise<unknown> = Promise.resolve();

/**
 * Calls `onChange` when the database reports new or updated events. Returns whether the live
 * connection is up. The `dashboard` channel is set up by the dashboard_realtime migration.
 */
export function useLiveChanges(active: boolean, onChange: () => void): boolean {
  const [connected, setConnected] = useState(false);

  // Always the newest callback, so that a different one does not reopen the connection.
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let timer: number | undefined;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    const scheduleRefresh = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        onChangeRef.current();
      }, REFRESH_DELAY_MS);
    };

    void closing.then(() => {
      if (stopped) return;
      channel = supabase
        .channel('dashboard', { config: { private: true } })
        .on('broadcast', { event: 'changed' }, scheduleRefresh)
        .subscribe((status) => {
          if (stopped) return;
          setConnected(status === 'SUBSCRIBED');
          // Catches up on changes missed while disconnected.
          if (status === 'SUBSCRIBED') scheduleRefresh();
        });
    });

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      setConnected(false);
      if (channel) {
        closing = supabase.removeChannel(channel).catch(() => {});
      }
    };
  }, [active]);

  return connected;
}
