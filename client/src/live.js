import { useEffect, useRef } from 'react';

export function useLiveRefresh(load, subscribe, events, visibleMs, resetKey = '') {
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer = 0;
    const run = () => {
      if (!document.hidden) loadRef.current();
    };
    const arm = () => {
      window.clearInterval(timer);
      timer = window.setInterval(run, document.hidden ? 60_000 : visibleMs);
    };
    run();
    arm();
    const onVisibility = () => {
      if (!document.hidden) loadRef.current();
      arm();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const names = new Set(events.split(','));
    const unsubscribe = subscribe((event) => {
      if (names.has(event) && !document.hidden) loadRef.current();
    });
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribe();
    };
  }, [subscribe, events, visibleMs, resetKey]);
}
