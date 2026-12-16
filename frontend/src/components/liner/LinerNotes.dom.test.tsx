import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TrackDetail } from "../../types";
import { LinerNotes } from "./LinerNotes";
import { TrackFacts } from "./TrackFacts";

function detail(overrides: Partial<TrackDetail> = {}): TrackDetail {
  return {
    youtube_video_id: "vid1",
    title: "Blue in Green",
    artist: "Miles Davis",
    album: "Kind of Blue",
    album_artist: "Miles Davis",
    release_date: "1959-08-17",
    release_year: 1959,
    label: "Columbia",
    catalog_number: "CL 1355",
    isrc: "USSM15900001",
    track_number: 3,
    disc_number: 1,
    genres: ["jazz"],
    country: "US",
    language: "instrumental",
    bpm: 58,
    musical_key: "D minor",
    cover_url: null,
    summary: "A modal jazz ballad from Kind of Blue.",
    story: "Recorded in two sessions in 1959.",
    dj_note: "One for the rainy window.",
    lyric_snippet: null,
    lyrics: null,
    lyrics_source: null,
    moods: ["late night", "rainy day"],
    credits: [
      { role: "Trumpet", name: "Miles Davis" },
      { role: "Piano", name: "Bill Evans" },
    ],
    links: [
      {
        label: "Wikipedia",
        url: "https://en.wikipedia.org/wiki/Blue_in_Green",
      },
    ],
    charts: [
      {
        chart_name: "Billboard Hot 100",
        country: "US",
        peak: 1,
        weeks_on_chart: 12,
        year: 1959,
        source_url: "https://example.com/chart",
      },
    ],
    similar: [
      { youtube_video_id: "vid2", title: "So What", artist: "Miles Davis" },
    ],
    metadata_sources: [],
    ...overrides,
  };
}

describe("LinerNotes", () => {
  it("shows a loading state while the details are fetched", () => {
    render(<LinerNotes status="loading" detail={null} />);

    expect(screen.getByText("Fetching details…")).toBeInTheDocument();
  });

  it("says when a track has no details yet", () => {
    render(<LinerNotes status="missing" detail={null} />);

    expect(
      screen.getByText("Details not available for this track yet."),
    ).toBeInTheDocument();
  });

  it("offers a retry when the details are temporarily unavailable", () => {
    const onRetry = vi.fn();
    render(<LinerNotes status="error" detail={null} onRetry={onRetry} />);

    expect(
      screen.getByText("Details are not available at the moment."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("renders nothing when no track is on air", () => {
    const { container } = render(<LinerNotes status="idle" detail={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the story, DJ note and key lyric first", () => {
    render(<LinerNotes status="ready" detail={detail()} />);

    expect(
      screen.getByRole("tab", { name: "Story" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByText("A modal jazz ballad from Kind of Blue."),
    ).toBeInTheDocument();
    expect(screen.getByText("From the DJ")).toBeInTheDocument();
    expect(
      screen.getByText("One for the rainy window."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Recorded in two sessions in 1959."),
    ).toBeInTheDocument();
    expect(screen.getByText("Story source: Wikipedia")).toBeInTheDocument();
  });

  it("switches to the facts and credits tab", () => {
    render(<LinerNotes status="ready" detail={detail()} />);

    fireEvent.click(screen.getByRole("tab", { name: "Details" }));

    expect(screen.getByText("Kind of Blue")).toBeInTheDocument();
    expect(screen.getByText("Columbia")).toBeInTheDocument();
    expect(screen.queryByText("USSM15900001")).not.toBeInTheDocument();
    expect(screen.queryByText("Track")).not.toBeInTheDocument();
    expect(screen.queryByText("Disc")).not.toBeInTheDocument();
    expect(screen.getByText("Bill Evans")).toBeInTheDocument();
    expect(screen.getByText("Trumpet")).toBeInTheDocument();
    expect(screen.getByText("late night")).toBeInTheDocument();
    expect(screen.getByText("So What")).toBeInTheDocument();
  });

  it("labels the source role Main as Main artist", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          credits: [{ role: "Main", name: "Bamboo (The Band)" }],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Details" }));

    expect(screen.getByText("Main artist")).toBeInTheDocument();
    expect(screen.getByText("Bamboo (The Band)")).toBeInTheDocument();
  });

  it("hides album artist and Main when they repeat the on-air artist", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          artist: "Bamboo (The Band)",
          album_artist: "Bamboo (The Band)",
          credits: [{ role: "Main", name: "Bamboo (The Band)" }],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Details" }));

    expect(screen.queryByText("Album artist")).not.toBeInTheDocument();
    expect(screen.queryByText("Main artist")).not.toBeInTheDocument();
  });

  it("keeps album artist when it differs from the on-air artist", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          artist: "Frankie Valli",
          album_artist: "Frankie Valli & The Four Seasons",
          credits: [],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Details" }));

    expect(screen.getByText("Album artist")).toBeInTheDocument();
    expect(
      screen.getByText("Frankie Valli & The Four Seasons"),
    ).toBeInTheDocument();
  });

  it("hides the lyrics tab when the track has no lyrics", () => {
    render(<LinerNotes status="ready" detail={detail()} />);

    expect(
      screen.queryByRole("tab", { name: "Lyrics" }),
    ).not.toBeInTheDocument();
  });

  it("shows plain-text lyrics and their source in the lyrics tab", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          lyrics: "First line\nSecond line\n\nThird line",
          lyrics_source: "LyricFind via YouTube Music",
        })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Lyrics" }));

    const lyrics = screen.getByRole("region", { name: "Lyrics" });
    expect(lyrics.textContent).toBe("First line\nSecond line\n\nThird line");
    expect(
      screen.getByText("Lyrics: LyricFind via YouTube Music"),
    ).toBeInTheDocument();
  });

  it("opens on lyrics when a track has only lyrics", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          album: null,
          album_artist: null,
          release_date: null,
          release_year: null,
          label: null,
          catalog_number: null,
          genres: [],
          bpm: null,
          musical_key: null,
          country: null,
          language: null,
          summary: null,
          story: null,
          dj_note: null,
          lyric_snippet: null,
          lyrics: "Only the words",
          lyrics_source: null,
          moods: [],
          credits: [],
          links: [],
          charts: [],
          similar: [],
        })}
      />,
    );

    expect(screen.getByRole("tab", { name: "Lyrics" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("region", { name: "Lyrics" })).toHaveTextContent(
      "Only the words",
    );
  });

  it("switches to the chart history tab", () => {
    render(<LinerNotes status="ready" detail={detail()} />);

    fireEvent.click(screen.getByRole("tab", { name: "Charts" }));

    expect(screen.getByText("Billboard Hot 100")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Peak" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Source" })).toHaveAttribute(
      "href",
      "https://example.com/chart",
    );
  });

  it("credits the metadata providers on the details tab", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({ metadata_sources: ["Deezer", "MusicBrainz"] })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Details" }));

    expect(
      screen.getByText("Metadata: Deezer · MusicBrainz"),
    ).toBeInTheDocument();
  });

  it("moves between tabs with the arrow keys", () => {
    render(<LinerNotes status="ready" detail={detail()} />);

    const story = screen.getByRole("tab", { name: "Story" });
    story.focus();
    fireEvent.keyDown(story, { key: "ArrowRight" });

    expect(screen.getByRole("tab", { name: "Details" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("defaults to details when a track has facts but no story", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({ summary: null, story: null, dj_note: null })}
      />,
    );

    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Kind of Blue")).toBeInTheDocument();
  });

  it("shows friendly empty states for sparse details", () => {
    render(
      <LinerNotes
        status="ready"
        detail={detail({
          summary: null,
          story: null,
          dj_note: null,
          charts: [],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Story" }));
    expect(screen.getByText("No story for this track yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Charts" }));
    expect(screen.getByText("No chart history yet.")).toBeInTheDocument();
  });
});

describe("TrackFacts", () => {
  it("shows album, year and label under the artist", () => {
    render(<TrackFacts detail={detail()} />);

    expect(
      screen.getByText("Kind of Blue · 1959 · Columbia"),
    ).toBeInTheDocument();
  });

  it("renders nothing without facts", () => {
    const { container } = render(
      <TrackFacts detail={detail({ album: null, release_year: null, label: null })} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while the details are unavailable", () => {
    const { container } = render(<TrackFacts detail={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
