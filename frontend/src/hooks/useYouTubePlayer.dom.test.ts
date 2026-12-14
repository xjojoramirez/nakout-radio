import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastState } from "./useBroadcast";
import { useYouTubePlayer } from "./useYouTubePlayer";

function broadcast(overrides: Partial<BroadcastState> = {}): BroadcastState {
  return {
    track: {
      youtube_video_id: "a",
      title: "a",
      artist: "",
      thumbnail_url: "",
      duration_seconds: 200,
      position: 0,
      volume_offset_db: 0,
    },
    genre: null,
    source: "schedule",
    offset: 0,
    fetchedAt: Date.now(),
    rttMs: 0,
    phase: "playing",
    nextTrack: null,
    secondsUntilStart: null,
    preloadLead: 0,
    ...overrides,
  };
}

function nextTrack() {
  return { ...broadcast().track!, youtube_video_id: "b", title: "b" };
}

/** jsdom keeps `document.visibilityState` on the prototype; shadow it. */
function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

describe("useYouTubePlayer", () => {
  let players: any[];

  beforeEach(() => {
    window.localStorage.clear();
    players = [];
    if (!document.getElementById("yt-preload")) {
      const preloadEl = document.createElement("div");
      preloadEl.id = "yt-preload";
      document.body.appendChild(preloadEl);
    }
    class FakePlayer {
      opts: any;
      loadVideoById = vi.fn();
      playVideo = vi.fn();
      pauseVideo = vi.fn();
      mute = vi.fn();
      unMute = vi.fn();
      setVolume = vi.fn();
      seekTo = vi.fn();
      getPlayerState = vi.fn(() => 1);
      getCurrentTime = vi.fn(() => 0);
      destroy = vi.fn();
      constructor(_el: string, opts: any) {
        this.opts = opts;
        players.push(this);
      }
    }
    (window as unknown as { YT: unknown }).YT = {
      PlayerState: { PLAYING: 1, ENDED: 8, PAUSED: 2, CUED: 5 },
      Player: FakePlayer,
    };
  });

  afterEach(() => {
    delete (window as unknown as { YT?: unknown }).YT;
    Reflect.deleteProperty(document, "visibilityState");
    Reflect.deleteProperty(navigator, "connection");
    vi.useRealTimers();
  });

  it("creates a muted autoplay player for the live track", async () => {
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await waitFor(() => expect(players.length).toBe(1));
    expect(players[0].opts.videoId).toBe("a");
    expect(players[0].opts.playerVars.autoplay).toBe(1);
    expect(players[0].opts.playerVars.mute).toBe(1);
  });

  it("does not create a player while off air", async () => {
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ track: null }), vi.fn()),
    );
    await Promise.resolve();
    expect(players.length).toBe(0);
  });

  it("loads a changed track at the broadcast offset", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    rerender({
      b: broadcast({
        track: { ...broadcast().track!, youtube_video_id: "b" },
        offset: 12,
      }),
    });
    await waitFor(() =>
      expect(players[0].loadVideoById).toHaveBeenCalledWith({
        videoId: "b",
        startSeconds: expect.any(Number),
      }),
    );
  });

  it("seeks when the broadcast offset drifts from playback", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    players[0].getCurrentTime = vi.fn(() => 0);
    rerender({ b: broadcast({ offset: 30, fetchedAt: Date.now() }) });
    await waitFor(() => expect(players[0].seekTo).toHaveBeenCalled());
  });

  it("requests a resync when the track ends", async () => {
    const onEnded = vi.fn();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), onEnded));
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      players[0].opts.events.onStateChange({ data: 8 });
    });
    expect(onEnded).toHaveBeenCalled();
  });

  it("auto-reloads the current track after the player errors", async () => {
    vi.useFakeTimers();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      players[0].opts.events.onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "a",
      startSeconds: expect.any(Number),
    });
  });

  it("backs off between repeated errors", async () => {
    vi.useFakeTimers();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    const onError = players[0].opts.events.onError;
    act(() => {
      onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenCalledTimes(1);
    act(() => {
      onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenCalledTimes(2);
  });

  it("resets the retry backoff once playback resumes", async () => {
    vi.useFakeTimers();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      players[0].opts.events.onError();
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 1 });
    });
    act(() => {
      players[0].opts.events.onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenCalledTimes(1);
  });

  it("starts muted on first visit", () => {
    const { result } = renderHook(() =>
      useYouTubePlayer("yt-player", broadcast(), vi.fn()),
    );
    expect(result.current.muted).toBe(true);
  });

  it("toggleMute updates state and storage", async () => {
    const { result } = renderHook(() =>
      useYouTubePlayer("yt-player", broadcast(), vi.fn()),
    );
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      result.current.toggleMute();
    });
    await waitFor(() => expect(result.current.muted).toBe(false));
    expect(window.localStorage.getItem("nakout.muted")).toBe("false");
  });

  it("setVolume clamps, persists, and unmutes", async () => {
    const { result } = renderHook(() =>
      useYouTubePlayer("yt-player", broadcast(), vi.fn()),
    );
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      result.current.setVolume(150);
    });
    await waitFor(() => expect(result.current.volume).toBe(100));
    expect(window.localStorage.getItem("nakout.volume")).toBe("100");
    expect(result.current.muted).toBe(false);
  });

  it("falls back to muted when autoplay with sound is blocked", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("nakout.muted", "false");
    const { result } = renderHook(() =>
      useYouTubePlayer("yt-player", broadcast(), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(0);
    act(() => {
      players[0].opts.events.onReady();
    });
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(players[0].mute).toHaveBeenCalled();
    expect(result.current.muted).toBe(true);
    expect(window.localStorage.getItem("nakout.muted")).toBe("true");
  });

  it("starts playback at the server offset", async () => {
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 42 }), vi.fn()),
    );
    await waitFor(() => expect(players.length).toBe(1));
    expect(players[0].opts.playerVars.start).toBeGreaterThanOrEqual(42);
  });

  it("does not seek while the player is not playing", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 0 }), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(0);
    players[0].getCurrentTime.mockReturnValue(0);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(players[0].seekTo).not.toHaveBeenCalled();
  });

  it("resumes a player the mobile OS paused while the track is still live", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 10 }), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(2);
    players[0].getCurrentTime.mockReturnValue(5);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].seekTo).toHaveBeenCalledWith(expect.any(Number), true);
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
  });

  it("throttles resume attempts while the player stays non-playing", async () => {
    vi.useFakeTimers();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(2);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(2);
  });

  it("resumes immediately again after playback stops a second time", async () => {
    vi.useFakeTimers();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(2);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
    players[0].getPlayerState.mockReturnValue(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    players[0].getPlayerState.mockReturnValue(5);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(2);
  });

  it("does not resume a player paused by another app while the page is hidden", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 10 }), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(2); // paused by another app
    players[0].getCurrentTime.mockReturnValue(5);
    players[0].seekTo.mockClear();
    players[0].playVideo.mockClear();
    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    // Resuming from the background would take audio focus back and stop
    // whatever the listener opened in the other app.
    expect(players[0].seekTo).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("resumes once the page is visible again after a background pause", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 10 }), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(2);
    players[0].getCurrentTime.mockReturnValue(5);
    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(players[0].playVideo).not.toHaveBeenCalled();
    setVisibility("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].seekTo).toHaveBeenCalledWith(expect.any(Number), true);
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
  });

  it("keeps the pre-roll muted when the page is hidden and lost audio focus", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 1 }); // playing
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm the pre-roll
    });
    expect(players.length).toBe(2);
    players[1].playVideo.mockClear();
    players[1].seekTo.mockClear();
    players[0].pauseVideo.mockClear();
    setVisibility("hidden");
    players[0].getPlayerState.mockReturnValue(2); // another app took focus
    act(() => {
      vi.advanceTimersByTime(20000); // reach the boundary
    });
    // Do not promote/unmute the next track from the background.
    expect(players[1].seekTo).not.toHaveBeenCalled();
    expect(players[1].playVideo).not.toHaveBeenCalled();
    expect(players[0].pauseVideo).not.toHaveBeenCalled();
  });

  it("does not start a gap's next track in the background after a focus loss", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast({ offset: 0 }) } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    setVisibility("hidden");
    players[0].getPlayerState.mockReturnValue(2);
    act(() => {
      vi.advanceTimersByTime(1000); // tick records the interruption
    });
    // The track ends into a gap while the other app still has focus.
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 2,
        fetchedAt: Date.now(),
      }),
    });
    players[0].playVideo.mockClear();
    players[0].seekTo.mockClear();
    act(() => {
      vi.advanceTimersByTime(2000); // gap boundary
    });
    expect(players[0].playVideo).not.toHaveBeenCalled();
    expect(players[0].seekTo).not.toHaveBeenCalled();
  });

  it("does not start the next live track in the background after losing focus", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    setVisibility("hidden");
    players[0].getPlayerState.mockReturnValue(2);
    players[0].loadVideoById.mockClear();
    players[0].playVideo.mockClear();
    rerender({
      b: broadcast({ track: nextTrack(), offset: 0, fetchedAt: Date.now() }),
    });
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();

    setVisibility("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: expect.any(Number),
    });
    expect(players[0].playVideo).toHaveBeenCalled();
  });

  it("stays quiet in the background at a boundary after an observed focus loss", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    setVisibility("hidden");
    players[0].getPlayerState.mockReturnValue(2);
    act(() => {
      vi.advanceTimersByTime(1000); // tick observes the pause
    });
    players[0].getPlayerState.mockReturnValue(8); // then the track ends
    players[0].loadVideoById.mockClear();
    players[0].playVideo.mockClear();
    rerender({
      b: broadcast({ track: nextTrack(), offset: 0, fetchedAt: Date.now() }),
    });
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("remembers a background pause event before the next tick", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    setVisibility("hidden");
    act(() => {
      players[0].opts.events.onStateChange({ data: 2 }); // OS pause event
    });
    players[0].getPlayerState.mockReturnValue(8); // ends before the next tick
    players[0].loadVideoById.mockClear();
    players[0].playVideo.mockClear();
    rerender({
      b: broadcast({ track: nextTrack(), offset: 0, fetchedAt: Date.now() }),
    });
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("does not interfere while the player is buffering", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer("yt-player", broadcast({ offset: 0 }), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(3);
    players[0].getCurrentTime.mockReturnValue(0);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(players[0].seekTo).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("clears the autoplay fallback timer on unmount", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("nakout.muted", "false");
    const { unmount } = renderHook(() =>
      useYouTubePlayer("yt-player", broadcast(), vi.fn()),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      players[0].opts.events.onReady();
    });
    const player = players[0];
    unmount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(player.mute).not.toHaveBeenCalled();
  });

  it("reloads the same track when it ends and the server restarts it", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    players[0].getPlayerState.mockReturnValue(8);
    players[0].getCurrentTime.mockReturnValue(200);
    rerender({ b: broadcast({ offset: 0, fetchedAt: Date.now() }) });
    await waitFor(() =>
      expect(players[0].loadVideoById).toHaveBeenCalledWith({
        videoId: "a",
        startSeconds: expect.any(Number),
      }),
    );
  });

  it("keeps requesting a resync while the track has ended", async () => {
    vi.useFakeTimers();
    const onEnded = vi.fn();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), onEnded));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getPlayerState.mockReturnValue(8);
    act(() => {
      players[0].opts.events.onStateChange({ data: 8 });
    });
    expect(onEnded).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onEnded.mock.calls.length).toBeGreaterThan(1);
  });

  it("does not call player methods before the player is ready", async () => {
    vi.useFakeTimers();
    class LazyPlayer {
      opts: any;
      loadVideoById = vi.fn();
      playVideo = vi.fn();
      mute = vi.fn();
      unMute = vi.fn();
      setVolume = vi.fn();
      seekTo = vi.fn();
      destroy = vi.fn();
      // The real YouTube API only exposes these once the player is ready.
      getCurrentTime?: () => number;
      getPlayerState?: () => number;
      constructor(_el: string, opts: any) {
        this.opts = opts;
        players.push(this);
      }
      bind() {
        this.getCurrentTime = vi.fn(() => 0);
        this.getPlayerState = vi.fn(() => 1);
      }
    }
    (window as unknown as { YT: unknown }).YT = {
      PlayerState: { PLAYING: 1, ENDED: 8, PAUSED: 2, CUED: 5 },
      Player: LazyPlayer,
    };

    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    const player = players[0] as LazyPlayer;

    expect(() => {
      rerender({ b: broadcast({ offset: 20, fetchedAt: Date.now() }) });
    }).not.toThrow();
    expect(() => {
      act(() => {
        vi.advanceTimersByTime(3000);
      });
    }).not.toThrow();
    expect(player.seekTo).not.toHaveBeenCalled();

    act(() => {
      player.bind();
      player.opts.events.onReady();
    });
    rerender({ b: broadcast({ offset: 30, fetchedAt: Date.now() }) });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(player.seekTo).toHaveBeenCalled();
  });

  it("preloads the next track muted and paused during a gap", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 2,
        fetchedAt: Date.now(),
      }),
    });
    await waitFor(() =>
      expect(players[0].loadVideoById).toHaveBeenCalledWith({
        videoId: "b",
        startSeconds: 0,
      }),
    );
    expect(players[0].mute).toHaveBeenCalled();
    expect(players[0].pauseVideo).toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("does not drift-correct or auto-resume during a gap", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast({ offset: 10 }) } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 5,
        fetchedAt: Date.now(),
      }),
    });
    players[0].seekTo.mockClear();
    players[0].playVideo.mockClear();
    players[0].getPlayerState.mockReturnValue(2); // PAUSED during preload
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(players[0].seekTo).not.toHaveBeenCalled();
    expect(players[0].playVideo).not.toHaveBeenCalled();
  });

  it("stops requesting a resync while the gap is on", async () => {
    vi.useFakeTimers();
    const onEnded = vi.fn();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, onEnded),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      players[0].opts.events.onStateChange({ data: 8 });
    });
    expect(onEnded).toHaveBeenCalledTimes(1);
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 5,
        fetchedAt: Date.now(),
      }),
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("retries the upcoming track when preloading fails during a gap", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 10,
        fetchedAt: Date.now(),
      }),
    });
    act(() => {
      players[0].opts.events.onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].loadVideoById).toHaveBeenLastCalledWith({
      videoId: "b",
      startSeconds: 0,
    });
  });

  it("starts the preloaded track when the gap ends", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      rerender({
        b: broadcast({
          phase: "gap",
          nextTrack: nextTrack(),
          secondsUntilStart: 2,
          fetchedAt: Date.now(),
          rttMs: 0,
        }),
      });
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: 0,
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(players[0].seekTo).toHaveBeenCalledWith(0, true);
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending gap start when a playing frame arrives", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      rerender({
        b: broadcast({
          phase: "gap",
          nextTrack: nextTrack(),
          secondsUntilStart: 2,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      rerender({
        b: broadcast({
          track: nextTrack(),
          offset: 0,
          fetchedAt: Date.now(),
        }),
      });
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
  });

  it("reuses the preloaded video instead of reloading it when it goes live", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    rerender({
      b: broadcast({
        phase: "gap",
        nextTrack: nextTrack(),
        secondsUntilStart: 2,
        fetchedAt: Date.now(),
      }),
    });
    await waitFor(() =>
      expect(players[0].loadVideoById).toHaveBeenCalledWith({
        videoId: "b",
        startSeconds: 0,
      }),
    );
    rerender({
      b: broadcast({ track: nextTrack(), offset: 0, fetchedAt: Date.now() }),
    });
    await waitFor(() => expect(players[0].seekTo).toHaveBeenCalled());
    expect(players[0].loadVideoById).toHaveBeenCalledTimes(1);
  });

  it("joins mid-gap with the next video paused and starts it at the boundary", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          phase: "gap",
          nextTrack: nextTrack(),
          secondsUntilStart: 2,
          fetchedAt: Date.now(),
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    expect(players[0].opts.videoId).toBe("b");
    expect(players[0].opts.playerVars.start).toBe(0);
    act(() => {
      players[0].opts.events.onReady();
    });
    expect(players[0].pauseVideo).toHaveBeenCalled();
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(players[0].playVideo).toHaveBeenCalledTimes(1);
  });

  it("cues the next track at the top of the lead window without playing it", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 15,
          preloadLead: 10,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    act(() => {
      vi.advanceTimersByTime(5000); // crosses boundaryAt - 10 s
    });
    expect(players.length).toBe(2);
    expect(players[1].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: 0,
    });
    expect(players[1].mute).toHaveBeenCalled();
    expect(players[1].pauseVideo).toHaveBeenCalled();
    expect(players[1].playVideo).not.toHaveBeenCalled();
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
  });

  it("starts the muted preload only inside the last five seconds", async () => {
    vi.useFakeTimers();
    const state = broadcast({
      nextTrack: nextTrack(),
      secondsUntilStart: 15,
      preloadLead: 10,
    });
    renderHook(() => useYouTubePlayer("yt-player", state, vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // cue at boundaryAt - 10 s
    });
    expect(players[1].pauseVideo).toHaveBeenCalled();
    expect(players[1].playVideo).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(4000); // boundaryAt - 6 s
    });
    expect(players[1].playVideo).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1000); // boundaryAt - 5 s
    });
    expect(players[1].playVideo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2000); // still before the boundary
    });
    expect(players[1].playVideo).toHaveBeenCalledTimes(1);
  });

  it("skips the pre-roll when Save-Data is enabled", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true, effectiveType: "4g" },
    });
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 15,
          preloadLead: 10,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(players.length).toBe(1);
  });

  it("skips the pre-roll on a 3G connection", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: false, effectiveType: "3g" },
    });
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 15,
          preloadLead: 10,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(players.length).toBe(1);
  });

  it("pre-rolls on a fast connection", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: false, effectiveType: "4g" },
    });
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 15,
          preloadLead: 10,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(players.length).toBe(2);
  });

  it("does not pre-roll when the lead is disabled", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 5,
          preloadLead: 0,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(players.length).toBe(1);
  });

  it("swaps to the preloaded player at the boundary", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 1 }); // on air
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    act(() => {
      vi.advanceTimersByTime(20000); // reach the boundary
    });
    expect(players[1].seekTo).toHaveBeenCalled();
    expect(players[1].playVideo).toHaveBeenCalled();
    expect(players[1].setVolume).toHaveBeenCalledWith(70);
    expect(players[0].pauseVideo).toHaveBeenCalled();
    expect(result.current.playing).toBe(true);
  });

  it("ignores state events from the demoted player after a swap", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 2 }); // late PAUSED
    });
    expect(result.current.playing).toBe(true);
  });

  it("keeps the active player idle during a gap when the preload is healthy", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    players[0].loadVideoById.mockClear();
    act(() => {
      rerender({
        b: broadcast({
          phase: "gap",
          nextTrack: nextTrack(),
          secondsUntilStart: 2,
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(players[1].playVideo).toHaveBeenCalled();
  });

  it("falls back to the gap preload when the pre-roll player errors", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    act(() => {
      players[1].opts.events.onError();
    });
    players[0].loadVideoById.mockClear();
    act(() => {
      rerender({
        b: broadcast({
          phase: "gap",
          nextTrack: nextTrack(),
          secondsUntilStart: 2,
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: 0,
    });
  });

  it("cancels the pre-roll when the current track changes", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    act(() => {
      rerender({
        b: broadcast({
          track: { ...broadcast().track!, youtube_video_id: "c", title: "c" },
          offset: 0,
          fetchedAt: Date.now(),
        }),
      });
    });
    expect(players[1].pauseVideo).toHaveBeenCalled();
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "c",
      startSeconds: expect.any(Number),
    });
    players[1].playVideo.mockClear();
    act(() => {
      vi.advanceTimersByTime(25000); // the stale swap timer would have fired
    });
    expect(players[1].playVideo).not.toHaveBeenCalled();
  });

  it("destroys both players and clears timers on unmount", async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    unmount();
    expect(players[0].destroy).toHaveBeenCalled();
    expect(players[1].destroy).toHaveBeenCalled();
    expect(() => {
      act(() => {
        vi.advanceTimersByTime(60000);
      });
    }).not.toThrow();
  });

  it("requests a resync when the swap happens", async () => {
    vi.useFakeTimers();
    const onEnded = vi.fn();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        onEnded,
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap
    });
    expect(players.length).toBe(2);
    expect(onEnded).toHaveBeenCalled();
  });

  it("does not re-arm or drift-seek after the boundary while the broadcast is stale", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap
    });
    expect(players.length).toBe(2);
    players[0].loadVideoById.mockClear();
    players[1].loadVideoById.mockClear();
    players[1].seekTo.mockClear();
    act(() => {
      rerender({
        b: broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(2000); // ticks over the stale broadcast
    });
    expect(players[0].loadVideoById).not.toHaveBeenCalled();
    expect(players[1].loadVideoById).not.toHaveBeenCalled();
    expect(players[1].seekTo).not.toHaveBeenCalled();
  });

  it("does not arm the pre-roll after the boundary has passed", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: -1,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(players.length).toBe(1);
  });

  it("keeps the pre-roll buffer across poll jitter", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    expect(players[1].loadVideoById).toHaveBeenCalledTimes(1);
    act(() => {
      rerender({
        b: broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 19.5, // boundary estimate moved ~0.5 s
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[1].loadVideoById).toHaveBeenCalledTimes(1);
  });

  it("retries the active player when it errors after a swap", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap
    });
    expect(players.length).toBe(2);
    act(() => {
      rerender({
        b: broadcast({
          track: nextTrack(),
          offset: 0,
          fetchedAt: Date.now(),
        }),
      });
    });
    players[1].loadVideoById.mockClear();
    act(() => {
      players[1].opts.events.onError();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[1].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: expect.any(Number),
    });
  });

  it("does not touch the active player when the pre-roll errors after a swap", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: nextTrack(),
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap
    });
    expect(players.length).toBe(2);
    players[1].loadVideoById.mockClear();
    act(() => {
      players[0].opts.events.onError(); // the demoted ex-active player
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(players[1].loadVideoById).not.toHaveBeenCalled();
    expect(players[0].pauseVideo).toHaveBeenCalled();
  });

  it("promotes the next track across two consecutive boundaries", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap for "b"
    });
    expect(players.length).toBe(2);
    act(() => {
      rerender({
        b: broadcast({
          track: nextTrack(),
          offset: 0,
          nextTrack: { ...nextTrack(), youtube_video_id: "c", title: "c" },
          secondsUntilStart: 25,
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm "c" into the demoted player
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "c",
      startSeconds: 0,
    });
    act(() => {
      vi.advanceTimersByTime(20000); // second boundary
    });
    expect(players[0].seekTo).toHaveBeenCalled();
    expect(players[1].pauseVideo).toHaveBeenCalled();
  });

  it("re-arms the same video for the following boundary in a single-track genre", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: { ...broadcast().track! },
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap (same video id)
    });
    expect(players.length).toBe(2);
    players[0].loadVideoById.mockClear();
    act(() => {
      rerender({
        b: broadcast({
          nextTrack: { ...broadcast().track! },
          secondsUntilStart: 25,
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm the demoted player
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "a",
      startSeconds: 0,
    });
  });

  it("promotes a changed next track that arrives mid-window", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm "b"
    });
    expect(players.length).toBe(2);
    act(() => {
      rerender({
        b: broadcast({
          nextTrack: { ...nextTrack(), youtube_video_id: "c", title: "c" },
          secondsUntilStart: 20.5, // new boundary lands just past the "b" timer
          preloadLead: 20,
          fetchedAt: Date.now(),
        }),
      });
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm "c", drop the "b" timer
    });
    expect(players[1].loadVideoById).toHaveBeenCalledWith({
      videoId: "c",
      startSeconds: 0,
    });
    act(() => {
      vi.advanceTimersByTime(16000); // reach the new boundary
    });
    expect(players[1].seekTo).toHaveBeenCalled();
  });

  it("applies a back-jump frame once the post-swap grace has passed", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(25000); // arm + swap (active is now "b")
    });
    expect(players.length).toBe(2);
    players[1].loadVideoById.mockClear();
    act(() => {
      vi.advanceTimersByTime(4000); // beyond POST_SWAP_GRACE_MS
    });
    act(() => {
      rerender({
        b: broadcast({
          track: { ...broadcast().track!, youtube_video_id: "a", title: "a" },
          offset: 5,
          nextTrack: nextTrack(), // "b" — the active video
          fetchedAt: Date.now(),
        }),
      });
    });
    expect(players[1].loadVideoById).toHaveBeenCalledWith({
      videoId: "a",
      startSeconds: expect.any(Number),
    });
  });

  it("applies the track's loudness offset to the player volume", async () => {
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          track: { ...broadcast().track!, volume_offset_db: -6.02 },
        }),
        vi.fn(),
      ),
    );
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      players[0].opts.events.onReady();
    });
    // Stored volume 70, attenuated by ~6.02 dB.
    await waitFor(() => expect(players[0].setVolume).toHaveBeenCalledWith(35));
  });

  it("re-applies the loudness offset when the volume changes", async () => {
    const { result } = renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          track: { ...broadcast().track!, volume_offset_db: -6.02 },
        }),
        vi.fn(),
      ),
    );
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      result.current.setVolume(50);
    });
    await waitFor(() => expect(players[0].setVolume).toHaveBeenCalledWith(25));
  });

  it("re-applies the volume when a correction arrives mid-track", async () => {
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      { initialProps: { b: broadcast() } },
    );
    await waitFor(() => expect(players.length).toBe(1));
    rerender({
      b: broadcast({
        track: { ...broadcast().track!, volume_offset_db: -6.02 },
      }),
    });
    await waitFor(() => expect(players[0].setVolume).toHaveBeenCalledWith(35));
  });

  it("clamps a boosted volume at the player ceiling", async () => {
    const { result } = renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          track: { ...broadcast().track!, volume_offset_db: 6 },
        }),
        vi.fn(),
      ),
    );
    await waitFor(() => expect(players.length).toBe(1));
    act(() => {
      result.current.setVolume(90);
    });
    await waitFor(() => expect(players[0].setVolume).toHaveBeenCalledWith(100));
  });

  it("promotes the preload with the next track's loudness offset", async () => {
    vi.useFakeTimers();
    renderHook(() =>
      useYouTubePlayer(
        "yt-player",
        broadcast({
          nextTrack: { ...nextTrack(), volume_offset_db: -6.02 },
          secondsUntilStart: 25,
          preloadLead: 20,
        }),
        vi.fn(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      players[0].opts.events.onStateChange({ data: 1 }); // on air
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm
    });
    expect(players.length).toBe(2);
    act(() => {
      vi.advanceTimersByTime(20000); // reach the boundary
    });
    expect(players[1].setVolume).toHaveBeenCalledWith(35);
  });

  it("reloads instead of seeking when the track ran out while the page was frozen", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), vi.fn()));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getCurrentTime.mockReturnValue(195);
    players[0].getPlayerState.mockReturnValue(2); // PAUSED by the OS on lock
    act(() => {
      vi.setSystemTime(Date.now() + 200_000); // track ran out while frozen
    });
    players[0].loadVideoById.mockClear();
    players[0].seekTo.mockClear();
    players[0].playVideo.mockClear();
    // The live target is now past the track's runtime; the tick must
    // reload at the live position — a seek would land beyond the video.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(players[0].seekTo).not.toHaveBeenCalled();
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "a",
      startSeconds: expect.any(Number),
    });
    expect(players[0].playVideo).toHaveBeenCalled();
  });

  it("promotes the passed boundary's preload when the page becomes visible", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            track: { ...broadcast().track!, duration_seconds: 200 },
            nextTrack: nextTrack(),
            secondsUntilStart: 25,
            preloadLead: 20,
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(5000); // arm the pre-roll
    });
    expect(players.length).toBe(2);
    act(() => {
      vi.setSystemTime(Date.now() + 30_000); // boundary passed while hidden
    });
    // The frame refreshed while the page was hidden: the gap is on and
    // the preloaded player is still idling muted.
    rerender({
      b: broadcast({
        phase: "gap",
        track: { ...broadcast().track!, duration_seconds: 200 },
        nextTrack: nextTrack(),
        offset: 205,
        secondsUntilStart: -5,
        preloadLead: 20,
        fetchedAt: Date.now(),
      }),
    });
    players[1].seekTo.mockClear();
    players[1].playVideo.mockClear();
    players[0].pauseVideo.mockClear();
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(players[1].seekTo).toHaveBeenCalledWith(expect.any(Number), true);
    expect(players[1].playVideo).toHaveBeenCalled();
    expect(players[0].pauseVideo).toHaveBeenCalled();
  });

  it("requests a fresh broadcast when the page becomes visible", async () => {
    vi.useFakeTimers();
    const onEnded = vi.fn();
    renderHook(() => useYouTubePlayer("yt-player", broadcast(), onEnded));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onEnded).toHaveBeenCalledTimes(1); // the hook's refresh callback
  });

  it("catches up past an ended track on the next tick", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const { rerender } = renderHook(
      ({ b }: { b: BroadcastState }) =>
        useYouTubePlayer("yt-player", b, vi.fn()),
      {
        initialProps: {
          b: broadcast({
            track: { ...broadcast().track!, duration_seconds: 10 },
          }),
        },
      },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(players.length).toBe(1);
    players[0].getCurrentTime.mockReturnValue(10);
    act(() => {
      players[0].opts.events.onStateChange({ data: 8 }); // ENDED
    });
    act(() => {
      vi.setSystemTime(Date.now() + 20_000);
    });
    players[0].loadVideoById.mockClear();
    rerender({
      b: broadcast({
        track: nextTrack(),
        offset: 6,
        fetchedAt: Date.now(),
      }),
    });
    act(() => {
      vi.advanceTimersByTime(1000); // one reconcile tick
    });
    expect(players[0].loadVideoById).toHaveBeenCalledWith({
      videoId: "b",
      startSeconds: expect.any(Number),
    });
    expect(players[0].playVideo).toHaveBeenCalled();
  });
});
