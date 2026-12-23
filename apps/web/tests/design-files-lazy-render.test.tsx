// @vitest-environment jsdom

// The pages grid and image masonry render incrementally so a large web-clone
// project does not mount thousands of cards at once. HTML cards use a direct
// URL-loaded iframe (loading="lazy"), so mounting a batch never starts a
// JavaScript fetch for page source.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { DesignFilesPanel } from "../src/components/DesignFilesPanel";
import type { ProjectFile } from "../src/types";

// Stub localStorage with an in-memory store so no test bleeds view state into
// the next (same convention as tests/components/DesignFilesPanel.test.tsx).
const lsStore = new Map<string, string>();

// Manually triggerable IntersectionObserver stand-in. jsdom ships no
// IntersectionObserver, and the component treats that as "everything is
// immediately visible" - so lazy behavior can only be asserted by installing
// a fake whose intersections the test fires explicitly.
type IntersectionCallback = (
  entries: IntersectionObserverEntry[],
  observer: IntersectionObserver,
) => void;

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  static reset(): void {
    FakeIntersectionObserver.instances = [];
  }

  readonly observed = new Set<Element>();

  constructor(
    readonly callback: IntersectionCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

function fireIntersection(target: Element): void {
  for (const instance of [...FakeIntersectionObserver.instances]) {
    if (!instance.observed.has(target)) continue;
    instance.callback(
      [{ isIntersecting: true, target } as unknown as IntersectionObserverEntry],
      instance as unknown as IntersectionObserver,
    );
  }
}

/** Reveal grid batches until the sentinel disappears (list fully rendered). */
function drainGridSentinel(maxRounds = 30): void {
  for (let round = 0; round < maxRounds; round += 1) {
    const sentinel = screen.queryByTestId("design-files-grid-sentinel");
    if (!sentinel) return;
    act(() => fireIntersection(sentinel));
  }
  throw new Error("grid sentinel never drained");
}

const BASE_MTIME = 1700000000000;

function htmlFile(name: string, index: number): ProjectFile {
  return {
    name,
    path: name,
    type: "file",
    size: 4096,
    mtime: BASE_MTIME - index * 1000,
    kind: "html",
    mime: "text/html",
  };
}

/**
 * Nested pages shaped like the web-clone incident project: every file lives
 * several directories deep (`ja/plugins/p1/index.html`), none at the root.
 */
function nestedHtmlFiles(count: number, localeRoot = "ja"): ProjectFile[] {
  return Array.from({ length: count }, (_, i) =>
    htmlFile(`${localeRoot}/plugins/p${i + 1}/index.html`, i),
  );
}

function imageFile(name: string, index: number): ProjectFile {
  return {
    name,
    path: name,
    type: "file",
    size: 2048,
    mtime: BASE_MTIME - index * 1000,
    kind: "image",
    mime: "image/png",
  };
}

async function renderPanel(
  files: ProjectFile[],
  overrides: Partial<ComponentProps<typeof DesignFilesPanel>> = {},
) {
  const result = render(
    <DesignFilesPanel
      projectId="lazy-render-project"
      files={files}
      liveArtifacts={[]}
      onRefreshFiles={vi.fn()}
      onOpenFile={vi.fn()}
      onOpenLiveArtifact={vi.fn()}
      onRenameFile={vi.fn()}
      onDeleteFile={vi.fn()}
      onDeleteFiles={vi.fn()}
      onUpload={vi.fn()}
      onUploadFiles={vi.fn()}
      onPaste={vi.fn()}
      onNewSketch={vi.fn()}
      {...overrides}
    />,
  );
  // HTML cards wait for the offline-preview answer before rendering.
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
  return result;
}

function stubNoFetch() {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(
    JSON.stringify({ status: {} }),
    { status: 200 },
  ));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function expectNoSourceFetch(fetchMock: ReturnType<typeof stubNoFetch>) {
  expect(
    fetchMock.mock.calls.every(call => !String(call[0]).includes("/raw/")),
  ).toBe(true);
}

beforeEach(() => {
  lsStore.clear();
  FakeIntersectionObserver.reset();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => lsStore.get(key) ?? null,
    setItem: (key: string, value: string) => {
      lsStore.set(key, value);
    },
    removeItem: (key: string) => {
      lsStore.delete(key);
    },
    clear: () => {
      lsStore.clear();
    },
  });
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DesignFilesPanel direct HTML thumbnails", () => {
  it("mounts the initial HTML batch as lazy iframes with direct raw URLs and no source fetch", async () => {
    const fetchMock = stubNoFetch();
    const { container } = await renderPanel(nestedHtmlFiles(200));

    const iframes = Array.from(
      container.querySelectorAll<HTMLIFrameElement>(".df-card-thumb iframe"),
    );
    expect(iframes).toHaveLength(48);
    expect(iframes[0]?.getAttribute("src")).toBe(
      `/api/projects/lazy-render-project/raw/ja/plugins/p1/index.html?v=${BASE_MTIME}&odPreviewBridge=base`,
    );
    expect(iframes.every((iframe) => iframe.getAttribute("loading") === "lazy"))
      .toBe(true);
    expect(iframes.every((iframe) => iframe.getAttribute("src")))
      .toBe(true);
    expectNoSourceFetch(fetchMock);
  });

  it("renders 48 HTML cards initially and grows to 96 on sentinel intersection", async () => {
    const fetchMock = stubNoFetch();
    const { container } = await renderPanel(nestedHtmlFiles(500));

    expect(container.querySelectorAll(".df-card-grid .df-card").length).toBe(48);
    expect(container.querySelectorAll(".df-card-thumb iframe").length).toBe(48);

    const sentinel = screen.getByTestId("design-files-grid-sentinel");
    act(() => fireIntersection(sentinel));
    expect(container.querySelectorAll(".df-card-grid .df-card").length).toBe(96);
    expect(container.querySelectorAll(".df-card-thumb iframe").length).toBe(96);
    expectNoSourceFetch(fetchMock);
  });
});

describe("DesignFilesPanel incremental grid rendering", () => {
  it("renders the image masonry incrementally behind the same sentinel", async () => {
    const fetchMock = stubNoFetch();
    const { container } = await renderPanel(
      Array.from({ length: 120 }, (_, i) => imageFile(`img-${i + 1}.png`, i)),
    );

    expect(
      container.querySelectorAll(".df-image-masonry .df-card--image").length,
    ).toBe(48);

    const sentinel = screen.getByTestId("design-files-grid-sentinel");
    act(() => fireIntersection(sentinel));
    expect(
      container.querySelectorAll(".df-image-masonry .df-card--image").length,
    ).toBe(96);
    expectNoSourceFetch(fetchMock);
  });

  it("adds no visible chrome: no load-more button and no loading copy", async () => {
    const fetchMock = stubNoFetch();
    const { container } = await renderPanel(nestedHtmlFiles(500));

    const sentinel = screen.getByTestId("design-files-grid-sentinel");
    expect(sentinel.textContent).toBe("");
    const grid = container.querySelector(".df-card-grid")!;
    for (const button of Array.from(grid.querySelectorAll("button"))) {
      expect(button.closest(".df-card")).not.toBeNull();
    }
    expectNoSourceFetch(fetchMock);
  });
});

// Semantics guard: the root view's recursive flat listing is intentional -
// the lazy-render behavior must not silently turn it into an
// immediate-children-only listing. Green before AND after.
describe("DesignFilesPanel root recursive listing (guard)", () => {
  it("still lists every nested file at the root and can reveal them all", {
    timeout: 15_000,
  }, async () => {
    const fetchMock = stubNoFetch();
    const { container } = await renderPanel(nestedHtmlFiles(200));

    expect(
      document.querySelector(
        "[data-testid='design-files-tab-cat:html'] [data-filter-count]",
      )?.textContent,
    ).toBe("200");

    drainGridSentinel();
    expect(container.querySelectorAll(".df-card-grid .df-card").length).toBe(200);
    expect(container.querySelectorAll(".df-card-thumb iframe").length).toBe(200);
    expect(
      screen.getByTestId("design-file-row-ja/plugins/p1/index.html"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("design-file-row-ja/plugins/p200/index.html"),
    ).toBeTruthy();
    expectNoSourceFetch(fetchMock);
  });
});
