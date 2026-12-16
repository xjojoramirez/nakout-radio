import type {
  AddedPlaylist,
  BroadcastNow,
  ChannelPlaylist,
  ChannelSource,
  ChangelogEntry,
  CurrentGenre,
  Genre,
  GenreDetail,
  QueueState,
  ScheduleSlot,
  ScheduleToday,
  Track,
  TrackDetail,
  TrackDetailInput,
  TrackLibraryPage,
  StudioTrackDetail,
  EnrichmentStatus,
} from "../types";

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const resp = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!resp.ok) {
    let detail = `Request failed: ${resp.status}`;
    try {
      const body = (await resp.json()) as { detail?: string };
      if (body?.detail) detail = body.detail;
    } catch {
      // non-JSON error body; keep the default detail
    }
    throw new ApiError(resp.status, detail);
  }

  return (await resp.json()) as T;
}

export const api = {
  listGenres: () => request<Genre[]>("/genres"),
  getGenre: (slug: string) =>
    request<GenreDetail>(`/genres/${encodeURIComponent(slug)}`),
  scheduleNow: () => request<CurrentGenre>("/schedule/now"),
  now: () => request<BroadcastNow>("/now"),
  trackDetail: (videoId: string) =>
    request<TrackDetail>(`/tracks/${encodeURIComponent(videoId)}`),
  scheduleToday: () => request<ScheduleToday>("/schedule/today"),
  advance: (cursor: string, direction: "next" | "prev" | "random") =>
    request<{ track: Track | null; cursor: string }>("/queue/advance", {
      method: "POST",
      body: JSON.stringify({ cursor, direction }),
    }),
  login: (password: string) =>
    request<{ status: string }>("/studio/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ status: string }>("/studio/logout", { method: "POST" }),
  session: () => request<{ status: string }>("/studio/session"),
  changelog: (limit = 10) =>
    request<ChangelogEntry[]>(`/studio/changelog?limit=${limit}`),
  listTracks: (
    params: {
      q?: string;
      status?: "empty" | "auto" | "curated";
      unassigned?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    if (params.status) search.set("status", params.status);
    if (params.unassigned) search.set("unassigned", "true");
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.offset != null) search.set("offset", String(params.offset));
    const suffix = search.toString();
    return request<TrackLibraryPage>(
      `/studio/tracks${suffix ? `?${suffix}` : ""}`,
    );
  },
  studioTrack: (videoId: string) =>
    request<StudioTrackDetail>(
      `/studio/tracks/${encodeURIComponent(videoId)}`,
    ),
  saveStudioTrack: (videoId: string, body: TrackDetailInput) =>
    request<StudioTrackDetail>(
      `/studio/tracks/${encodeURIComponent(videoId)}`,
      { method: "PUT", body: JSON.stringify(body) },
    ),
  deleteStudioTrack: (videoId: string) =>
    request<{ status: string }>(
      `/studio/tracks/${encodeURIComponent(videoId)}`,
      { method: "DELETE" },
    ),
  enrichmentStatus: () =>
    request<EnrichmentStatus>("/studio/tracks/enrich/status"),
  enrichMissing: () =>
    request<{ started: boolean }>("/studio/tracks/enrich", {
      method: "POST",
    }),
  enrichTrack: (videoId: string) =>
    request<StudioTrackDetail>(
      `/studio/tracks/${encodeURIComponent(videoId)}/enrich`,
      { method: "POST" },
    ),
  fetchTrackLyrics: (videoId: string) =>
    request<StudioTrackDetail>(
      `/studio/tracks/${encodeURIComponent(videoId)}/lyrics`,
      { method: "POST" },
    ),
  genreTracks: (genreId: number) =>
    request<Track[]>(`/studio/genres/${genreId}/tracks`),
  genreQueue: (genreId: number) =>
    request<QueueState>(`/studio/genres/${genreId}/queue`),
  play: (genreId: number, youtubeVideoId: string) =>
    request<{ status: string }>("/studio/playback/play", {
      method: "POST",
      body: JSON.stringify({
        genre_id: genreId,
        youtube_video_id: youtubeVideoId,
      }),
    }),
  playbackNext: (genreId: number) =>
    request<{ status: string }>("/studio/playback/next", {
      method: "POST",
      body: JSON.stringify({ genre_id: genreId }),
    }),
  playbackPrev: (genreId: number) =>
    request<{ status: string }>("/studio/playback/prev", {
      method: "POST",
      body: JSON.stringify({ genre_id: genreId }),
    }),
  playbackAuto: () =>
    request<{ status: string }>("/studio/playback/auto", { method: "POST" }),
  playbackStop: () =>
    request<{ status: string }>("/studio/playback/stop", { method: "POST" }),
  setGenreOrder: (genreId: number, videoIds: string[]) =>
    request<{ status: string }>(`/studio/genres/${genreId}/order`, {
      method: "PUT",
      body: JSON.stringify({ video_ids: videoIds }),
    }),
  syncAll: () =>
    request<{ results: { id: number; synced: number; error: string | null }[] }>(
      "/studio/sync",
      { method: "POST" },
    ),
  getChannelSource: () => request<ChannelSource>("/studio/youtube/channel"),
  setChannelSource: (channel: string) =>
    request<ChannelSource>("/studio/youtube/channel", {
      method: "PUT",
      body: JSON.stringify({ channel }),
    }),
  listChannelPlaylists: () =>
    request<ChannelPlaylist[]>("/studio/youtube/playlists"),
  createGenre: (
    name: string,
    slug: string,
    color?: string,
    description = "",
  ) =>
    request<Genre>("/studio/genres", {
      method: "POST",
      body: JSON.stringify({
        name,
        slug,
        ...(color ? { color } : {}),
        description,
      }),
    }),
  updateGenre: (
    id: number,
    updates: Partial<
      Pick<Genre, "name" | "slug" | "is_default" | "color" | "description">
    >,
  ) =>
    request<Genre>(`/studio/genres/${id}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    }),
  deleteGenre: (id: number) =>
    request<{ status: string }>(`/studio/genres/${id}`, { method: "DELETE" }),
  createPlaylist: (genreId: number, url: string, label: string) =>
    request<{
      id: number;
      youtube_playlist_id: string;
      synced: number;
      sync_error: string | null;
    }>("/studio/playlists", {
      method: "POST",
      body: JSON.stringify({
        genre_id: genreId,
        youtube_playlist_url: url,
        label,
      }),
    }),
  listPlaylists: () => request<AddedPlaylist[]>("/studio/playlists"),
  refreshPlaylist: (id: number) =>
    request<{ id: number; synced: number }>(
      `/studio/playlists/${id}/refresh`,
      { method: "POST" },
    ),
  deletePlaylist: (id: number) =>
    request<{ status: string }>(`/studio/playlists/${id}`, { method: "DELETE" }),
  updatePlaylist: (id: number, updates: { genre_id: number }) =>
    request<{ status: string }>(`/studio/playlists/${id}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    }),
  listSlots: () => request<ScheduleSlot[]>("/studio/slots"),
  createSlot: (slot: {
    genre_id: number;
    days_of_week: number[];
    start_time: string;
  }) =>
    request<ScheduleSlot>("/studio/slots", {
      method: "POST",
      body: JSON.stringify(slot),
    }),
  updateSlot: (
    id: number,
    updates: Partial<{
      genre_id: number;
      days_of_week: number[];
      start_time: string;
    }>,
  ) =>
    request<ScheduleSlot>(`/studio/slots/${id}`, {
      method: "PUT",
      body: JSON.stringify(updates),
    }),
  deleteSlot: (id: number) =>
    request<{ status: string }>(`/studio/slots/${id}`, { method: "DELETE" }),
};
