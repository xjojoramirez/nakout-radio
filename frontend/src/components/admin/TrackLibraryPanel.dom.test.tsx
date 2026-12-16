import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  StudioTrackDetail,
  TrackLibraryItem,
  TrackLibraryPage,
} from "../../types";
import { api } from "../../api/client";
import { TrackLibraryPanel } from "./TrackLibraryPanel";

vi.mock("../../api/client", () => ({
  api: {
    listTracks: vi.fn(),
    studioTrack: vi.fn(),
    saveStudioTrack: vi.fn(),
    deleteStudioTrack: vi.fn(),
    enrichmentStatus: vi.fn(),
    enrichMissing: vi.fn(),
    enrichTrack: vi.fn(),
    fetchTrackLyrics: vi.fn(),
  },
}));

const mocked = api as unknown as {
  listTracks: ReturnType<typeof vi.fn>;
  studioTrack: ReturnType<typeof vi.fn>;
  saveStudioTrack: ReturnType<typeof vi.fn>;
  deleteStudioTrack: ReturnType<typeof vi.fn>;
  enrichmentStatus: ReturnType<typeof vi.fn>;
  enrichMissing: ReturnType<typeof vi.fn>;
  enrichTrack: ReturnType<typeof vi.fn>;
  fetchTrackLyrics: ReturnType<typeof vi.fn>;
};

function item(overrides: Partial<TrackLibraryItem> = {}): TrackLibraryItem {
  return {
    youtube_video_id: "vid1",
    title: "Blue in Green",
    artist: "Miles Davis",
    thumbnail_url: "",
    duration_seconds: 337,
    album: "Kind of Blue",
    release_year: 1959,
    status: "curated",
    completeness: 3,
    genres: ["Jazz"],
    needs_review: false,
    has_story: false,
    has_playlist: true,
    ...overrides,
  };
}

function page(items: TrackLibraryItem[]): TrackLibraryPage {
  return { items, total: items.length, limit: 50, offset: 0 };
}

function detail(
  overrides: Partial<StudioTrackDetail> = {},
): StudioTrackDetail {
  return {
    youtube_video_id: "vid1",
    title: "Blue in Green",
    artist: "Miles Davis",
    album: "Kind of Blue",
    album_artist: "Miles Davis",
    release_date: "1959-08-17",
    release_year: 1959,
    label: "Columbia",
    catalog_number: null,
    isrc: null,
    track_number: 3,
    disc_number: 1,
    genres: ["jazz"],
    country: "US",
    language: null,
    bpm: null,
    musical_key: null,
    cover_url: null,
    summary: "A modal jazz ballad.",
    story: "Recorded in two sessions in 1959.",
    dj_note: null,
    dj_note_public: true,
    lyric_snippet: null,
    lyrics: null,
    lyrics_source: null,
    moods: [],
    credits: [{ role: "Trumpet", name: "Miles Davis" }],
    links: [],
    charts: [
      {
        chart_name: "Billboard Hot 100",
        country: "US",
        peak: 1,
        weeks_on_chart: 12,
        year: 1959,
        source_url: "",
      },
    ],
    similar: [],
    sources: {},
    locked_fields: ["album"],
    needs_review: false,
    enriched_at: null,
    enrich_error: null,
    story_at: null,
    story_error: null,
    lyrics_at: null,
    lyrics_error: null,
    created_at: null,
    updated_at: null,
    status: "curated",
    completeness: 4,
    metadata_sources: [],
    nakout_playlists: [],
    ...overrides,
  };
}

function renderPanel() {
  const onNotice = vi.fn();
  const onError = vi.fn();
  const onCountChange = vi.fn();
  render(
    <TrackLibraryPanel
      onNotice={onNotice}
      onError={onError}
      onCountChange={onCountChange}
    />,
  );
  return { onNotice, onError, onCountChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.listTracks.mockResolvedValue(page([item()]));
  mocked.enrichmentStatus.mockResolvedValue({
    running: false,
    total: 1,
    enriched: 0,
    failed: 0,
    remaining: 1,
    stories: 0,
    stories_failed: 0,
    lyrics: 0,
    lyrics_failed: 0,
  });
});

describe("TrackLibraryPanel", () => {
  it("lists tracks with their detail status and completeness", async () => {
    const { onCountChange } = renderPanel();

    expect(await screen.findByText("Blue in Green")).toBeInTheDocument();
    expect(screen.getByText("Miles Davis")).toBeInTheDocument();
    expect(screen.getByText("Kind of Blue · 1959")).toBeInTheDocument();
    expect(screen.getByText("3/6")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Details status: Curated"),
    ).toBeInTheDocument();
    await waitFor(() => expect(onCountChange).toHaveBeenCalledWith(1));
  });

  it("searches by title or artist", async () => {
    renderPanel();
    await screen.findByText("Blue in Green");

    fireEvent.change(screen.getByLabelText("Search library"), {
      target: { value: "miles" },
    });

    await waitFor(() =>
      expect(mocked.listTracks).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "miles" }),
      ),
    );
  });

  it("filters by detail status", async () => {
    renderPanel();
    await screen.findByText("Blue in Green");

    fireEvent.change(screen.getByLabelText("Filter by status"), {
      target: { value: "empty" },
    });

    await waitFor(() =>
      expect(mocked.listTracks).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "empty" }),
      ),
    );
  });

  it("filters and badges tracks with no playlist", async () => {
    mocked.listTracks.mockResolvedValue(
      page([item({ has_playlist: false })]),
    );

    renderPanel();

    expect(
      await screen.findByText("no Nakout playlist"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("No Nakout playlist"));
    await waitFor(() =>
      expect(mocked.listTracks).toHaveBeenLastCalledWith(
        expect.objectContaining({ unassigned: true }),
      ),
    );
  });

  it("shows an empty state when nothing matches", async () => {
    mocked.listTracks.mockResolvedValue(page([]));

    renderPanel();

    expect(await screen.findByText("No tracks match.")).toBeInTheDocument();
  });

  it("opens the editor and saves manual edits with protection", async () => {
    mocked.studioTrack.mockResolvedValue(detail());
    mocked.saveStudioTrack.mockResolvedValue(
      detail({ album: "Kind of Blue (Legacy)" }),
    );
    const { onNotice } = renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );
    const album = await screen.findByLabelText("Album");
    expect(album).toHaveValue("Kind of Blue");

    fireEvent.change(album, { target: { value: "Kind of Blue (Legacy)" } });
    fireEvent.change(screen.getByLabelText("DJ note"), {
      target: { value: "One for the rainy window." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mocked.saveStudioTrack).toHaveBeenCalled());
    const [videoId, payload] = mocked.saveStudioTrack.mock.calls[0];
    expect(videoId).toBe("vid1");
    expect(payload.album).toBe("Kind of Blue (Legacy)");
    expect(payload.dj_note).toBe("One for the rainy window.");
    expect(payload.locked_fields).toContain("album");
    expect(payload.locked_fields).toContain("dj_note");
    expect(onNotice).toHaveBeenCalledWith("Track details saved");
  });

  it("shows the Nakout playlists a track belongs to", async () => {
    mocked.studioTrack.mockResolvedValue(
      detail({
        genres: ["jazz", "modal jazz"],
        nakout_playlists: [
          { slug: "jazz", name: "Jazz", color: "#f2a33a" },
          { slug: "opm", name: "OPM", color: "#5fb3b3" },
          { slug: "blues", name: "Blues", color: "" },
        ],
      }),
    );
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );

    const section = await screen.findByRole("group", {
      name: "Nakout playlist",
    });
    expect(within(section).getByText("Jazz")).toBeInTheDocument();
    expect(within(section).getByText("OPM")).toBeInTheDocument();
    expect(within(section).getByText("Blues")).toBeInTheDocument();
    expect(
      within(section).getByText("Genre queue used in Now Playing."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Genres")).toHaveValue(
      "jazz, modal jazz",
    );

    const items = within(section).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].style.getPropertyValue("--gc")).toBe("#f2a33a");
    expect(items[1].style.getPropertyValue("--gc")).toBe("#5fb3b3");
    expect(items[2].style.getPropertyValue("--gc")).toBe("var(--amber)");
  });

  it("says when a track is not on a Nakout playlist", async () => {
    mocked.studioTrack.mockResolvedValue(detail({ nakout_playlists: [] }));
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );

    expect(
      await screen.findByText("Not on a Nakout playlist."),
    ).toBeInTheDocument();
  });

  it("refuses to save a chart without a peak", async () => {
    mocked.studioTrack.mockResolvedValue(detail({ charts: [] }));
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Add chart" }));
    fireEvent.change(screen.getByLabelText("Chart 1 name"), {
      target: { value: "Billboard Hot 100" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Each chart needs a name and a peak position."),
    ).toBeInTheDocument();
    expect(mocked.saveStudioTrack).not.toHaveBeenCalled();
  });

  it("clears details after confirmation", async () => {
    mocked.studioTrack.mockResolvedValue(detail());
    mocked.deleteStudioTrack.mockResolvedValue({ status: "deleted" });
    const { onNotice } = renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear details" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Clear track details?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear details" }),
    );

    await waitFor(() =>
      expect(mocked.deleteStudioTrack).toHaveBeenCalledWith("vid1"),
    );
    expect(onNotice).toHaveBeenCalledWith("Track details cleared");
  });

  it("starts enrichment for missing details and reports progress", async () => {
    mocked.enrichMissing.mockResolvedValue({ started: true });
    mocked.enrichmentStatus
      .mockResolvedValueOnce({
        running: false,
        total: 1,
        enriched: 0,
        failed: 0,
        remaining: 1,
        stories: 0,
        stories_failed: 0,
        lyrics: 0,
        lyrics_failed: 0,
      })
      .mockResolvedValue({
        running: false,
        total: 1,
        enriched: 1,
        failed: 0,
        remaining: 0,
        stories: 1,
        stories_failed: 0,
        lyrics: 1,
        lyrics_failed: 0,
      });
    const { onNotice } = renderPanel();
    await screen.findByText("Blue in Green");
    const button = await screen.findByRole("button", {
      name: /Enrich missing/,
    });

    fireEvent.click(button);

    await waitFor(() => expect(mocked.enrichMissing).toHaveBeenCalled());
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        "Enriched 1 of 1 tracks · 1 story checked · 1 lyric checked",
      ),
    );
    expect(mocked.listTracks).toHaveBeenCalledTimes(2);
  });

  it("disables enrichment once every track has been checked", async () => {
    mocked.enrichmentStatus.mockResolvedValue({
      running: false,
      total: 1,
      enriched: 1,
      failed: 0,
      remaining: 0,
      stories: 1,
      stories_failed: 0,
      lyrics: 1,
      lyrics_failed: 0,
    });
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "All tracks checked" }),
    ).toBeDisabled();
  });

  it("offers to retry failed tracks", async () => {
    mocked.enrichmentStatus.mockResolvedValue({
      running: false,
      total: 1,
      enriched: 0,
      failed: 1,
      remaining: 0,
      stories: 1,
      stories_failed: 0,
      lyrics: 1,
      lyrics_failed: 0,
    });
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "Retry failed (1)" }),
    ).toBeEnabled();
  });

  it("keeps enriching while stories are still pending", async () => {
    mocked.enrichmentStatus.mockResolvedValue({
      running: false,
      total: 1,
      enriched: 1,
      failed: 0,
      remaining: 0,
      stories: 0,
      stories_failed: 0,
      lyrics: 1,
      lyrics_failed: 0,
    });
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "Enrich missing (1)" }),
    ).toBeEnabled();
  });

  it("keeps enriching while lyrics are still pending", async () => {
    mocked.enrichmentStatus.mockResolvedValue({
      running: false,
      total: 1,
      enriched: 1,
      failed: 0,
      remaining: 0,
      stories: 1,
      stories_failed: 0,
      lyrics: 0,
      lyrics_failed: 0,
    });
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "Enrich missing (1)" }),
    ).toBeEnabled();
  });

  it("marks tracks that have a story", async () => {
    mocked.listTracks.mockResolvedValue(page([item({ has_story: true })]));
    renderPanel();

    expect(await screen.findByText("story")).toBeInTheDocument();
  });

  it("flags fuzzy auto-matches for review", async () => {
    mocked.listTracks.mockResolvedValue(
      page([item({ needs_review: true })]),
    );
    renderPanel();

    expect(await screen.findByText("review")).toBeInTheDocument();
  });

  it("fetches lyrics into the editor and saves them protected", async () => {
    mocked.studioTrack.mockResolvedValue(detail());
    mocked.fetchTrackLyrics.mockResolvedValue(
      detail({
        lyrics: "Blue in green\nBring out the rain",
        lyrics_source: "LyricFind via YouTube Music",
        sources: {
          lyrics: {
            provider: "youtube_music",
            url: "https://music.youtube.com/watch?v=vid1",
            fetched_at: "2026-12-16T00:00:00",
          },
        },
      }),
    );
    const { onNotice } = renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );
    const lyrics = await screen.findByLabelText("Lyrics");
    expect(lyrics).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Fetch lyrics" }));

    await waitFor(() =>
      expect(mocked.fetchTrackLyrics).toHaveBeenCalledWith("vid1"),
    );
    await waitFor(() =>
      expect(lyrics).toHaveValue("Blue in green\nBring out the rain"),
    );
    expect(onNotice).toHaveBeenCalledWith("Lyrics fetched");
    expect(
      screen.getByText("Source: LyricFind via YouTube Music"),
    ).toBeInTheDocument();

    mocked.saveStudioTrack.mockResolvedValue(
      detail({ lyrics: "Blue in green\nBring out the rain" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mocked.saveStudioTrack).toHaveBeenCalled());
    const [videoId, payload] = mocked.saveStudioTrack.mock.calls[0];
    expect(videoId).toBe("vid1");
    expect(payload.lyrics).toBe("Blue in green\nBring out the rain");
    expect(payload.locked_fields).toContain("lyrics");
  });

  it("fetches provider details into the editor", async () => {
    mocked.studioTrack.mockResolvedValue(
      detail({
        album: null,
        sources: {},
        enriched_at: null,
        metadata_sources: [],
      }),
    );
    mocked.enrichTrack.mockResolvedValue(
      detail({
        album: "Kind of Blue",
        enriched_at: "2026-10-26T00:00:00",
        metadata_sources: ["Deezer"],
        sources: {
          album: {
            provider: "deezer",
            url: "https://www.deezer.com/track/1",
            fetched_at: "2026-10-26T00:00:00",
          },
        },
      }),
    );
    const { onNotice } = renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: /Blue in Green/ }),
    );
    const album = await screen.findByLabelText("Album");
    expect(album).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Fetch details" }));

    await waitFor(() => expect(album).toHaveValue("Kind of Blue"));
    expect(onNotice).toHaveBeenCalledWith("Details fetched");
    expect(screen.getByRole("link", { name: "Deezer" })).toHaveAttribute(
      "href",
      "https://www.deezer.com/track/1",
    );
  });
});
