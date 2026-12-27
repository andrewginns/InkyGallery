import { useEffect, useEffectEvent } from 'react';

interface UsePlaybackPollingOptions {
  enabled: boolean;
  refreshPlaybackAndDisplay: () => Promise<void>;
  intervalMs?: number;
}

export function usePlaybackPolling({
  enabled, refreshPlaybackAndDisplay, intervalMs = 5000,
}: UsePlaybackPollingOptions) {
  const refresh = useEffectEvent(refreshPlaybackAndDisplay);

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let stopped = false;
    let running = false;
    function schedule() {
      window.clearTimeout(timer);
      if (!stopped && !document.hidden) timer = window.setTimeout(poll, intervalMs);
    }
    async function poll() {
      if (stopped || running || document.hidden) return;
      window.clearTimeout(timer);
      running = true;
      try {
        await refresh();
      } finally {
        running = false;
        schedule();
      }
    }
    function onVisibility() {
      if (document.hidden) window.clearTimeout(timer);
      else void poll();
    }
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onVisibility);
    };
  }, [enabled, intervalMs]);
}
