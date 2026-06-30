import { useEffect, useRef } from "react";

/** Each entry: [scrollFraction 0-1, videoTime in seconds] — must be sorted ascending by scrollFraction. */
export type TimeMapEntry = [scrollFraction: number, videoTime: number];

function mapScrollToTime(pct: number, timeMap: TimeMapEntry[], videoDuration: number): number {
  if (timeMap.length === 0) return pct * videoDuration;
  const first = timeMap[0];
  const last  = timeMap[timeMap.length - 1];
  if (pct <= first[0]) return first[1];
  if (pct >= last[0])  return last[1];
  for (let i = 0; i < timeMap.length - 1; i++) {
    const [p0, t0] = timeMap[i];
    const [p1, t1] = timeMap[i + 1];
    if (pct >= p0 && pct <= p1) {
      return t0 + ((pct - p0) / (p1 - p0)) * (t1 - t0);
    }
  }
  return last[1];
}

export function useScrollVideo(videoDuration: number, timeMap?: TimeMapEntry[]) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    video.pause();
    video.preload = "auto";

    let desiredTime   = 0;
    let displayedTime = 0;
    let isSeeking     = false;
    let seekingTimeout: ReturnType<typeof setTimeout> | null = null;
    let rafId: number;

    const LERP           = 0.14;
    const MIN_SEEK_DELTA = 0.016; // ~1 frame @ 60 fps

    const getTargetTime = (): number => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0) return 0;
      const pct = Math.max(0, Math.min(1, window.scrollY / max));
      return timeMap && timeMap.length >= 2
        ? mapScrollToTime(pct, timeMap, videoDuration)
        : pct * videoDuration;
    };

    const clearSeekingLock = () => {
      isSeeking = false;
      if (seekingTimeout) { clearTimeout(seekingTimeout); seekingTimeout = null; }
    };

    /**
     * Reload the video element from scratch, then restore position.
     * Called when the browser has unloaded media from RAM after long inactivity
     * (readyState < HAVE_CURRENT_DATA = 2). The browser re-fetches from its
     * HTTP cache (304 Not Modified — no actual network round-trip).
     */
    const reloadToTime = (savedTime: number) => {
      clearSeekingLock();
      const restore = () => {
        video.currentTime = savedTime;
        displayedTime     = savedTime;
        desiredTime       = savedTime;
        video.pause();
        clearSeekingLock();
      };
      video.addEventListener("canplay", restore, { once: true });
      video.load();
    };

    const onSeeked  = () => clearSeekingLock();
    const onError   = () => clearSeekingLock();
    const onStalled = () => clearSeekingLock(); // unblock if browser stalls mid-seek

    video.addEventListener("seeked",  onSeeked);
    video.addEventListener("error",   onError);
    video.addEventListener("stalled", onStalled);

    const tick = () => {
      rafId = requestAnimationFrame(tick);
      const diff = desiredTime - displayedTime;
      displayedTime = Math.abs(diff) < 0.001 ? desiredTime : displayedTime + diff * LERP;
      if (!isSeeking && Math.abs(video.currentTime - displayedTime) > MIN_SEEK_DELTA) {
        isSeeking         = true;
        video.currentTime = displayedTime;
        seekingTimeout    = setTimeout(clearSeekingLock, 150);
      }
    };

    const onScroll = () => { desiredTime = getTargetTime(); };

    const start = () => {
      desiredTime       = getTargetTime();
      displayedTime     = desiredTime;
      video.currentTime = desiredTime;
      rafId = requestAnimationFrame(tick);
    };

    /**
     * Tab becomes visible again.
     *
     * Case A — short absence (readyState >= 2, media still in RAM):
     *   Clear any stuck seeking lock, re-pause, re-sync position.
     *
     * Case B — long absence (readyState < 2, browser evicted media from RAM):
     *   Call video.load() to re-fetch from cache, restore saved position on canplay.
     *
     * This handles everything from a 1-second tab switch to weeks of inactivity.
     */
    const onVisibilityChange = () => {
      if (document.hidden) return;
      clearSeekingLock();
      video.pause();

      if (video.readyState >= 2) {
        // (A) still in memory — just re-sync
        if (Math.abs(video.currentTime - displayedTime) > MIN_SEEK_DELTA) {
          video.currentTime = displayedTime;
        }
      } else {
        // (B) browser unloaded the video — full reload needed
        reloadToTime(displayedTime);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    /**
     * Watchdog — prevents the RAF loop from deadlocking if `seeked` never fires.
     * Rare but possible in some browser/codec combinations; resolves within 300 ms.
     */
    const watchdog = setInterval(() => {
      if (isSeeking && seekingTimeout === null) clearSeekingLock();
    }, 300);

    if (video.readyState >= 1) {
      start();
    } else {
      video.addEventListener("loadedmetadata", start, { once: true });
    }

    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      cancelAnimationFrame(rafId);
      clearInterval(watchdog);
      if (seekingTimeout) clearTimeout(seekingTimeout);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      video.removeEventListener("seeked",  onSeeked);
      video.removeEventListener("error",   onError);
      video.removeEventListener("stalled", onStalled);
    };
  }, [videoDuration, timeMap]);

  return videoRef;
}
