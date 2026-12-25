// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { __resetPreviewIsolationCache } from "../../src/runtime/powered-preview";
import { CollabProvider } from "../../src/collab/collab-context";
import {
  DesignFilesPanel,
  type DesignFilesNavState,
} from "../../src/components/DesignFilesPanel";
import { mergeGitContextFiles } from "../../src/components/design-files/gitContextFiles";
import type {
  ProjectFile,
  ProjectFileKind,
  ProjectFolder,
} from "../../src/types";
import { VISUAL_STABILITY_STORAGE_KEY } from "../../src/utils/visualStability";
import { workspaceContextFixture } from "../helpers/workspace-context";

function folder(path: string): ProjectFolder {
  return {
    name: path.split("/").pop() ?? path,
    path,
    type: "dir",
    size: 0,
    mtime: 1700000000,
  };
}

// Stub localStorage so the component's view-state persistence writes to an
// in-memory store. Cleared in beforeEach so no test bleeds state into the next.
const lsStore = new Map<string, string>();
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

beforeEach(() => {
  lsStore.clear();
});

function extForKind(kind: ProjectFileKind): string {
  if (kind === "html") return "html";
  if (kind === "image") return "png";
  if (kind === "sketch") return "sketch.json";
  if (kind === "text") return "txt";
  if (kind === "code") return "ts";
  if (kind === "pdf") return "pdf";
  return "bin";
}

function file(
  overrides: Partial<ProjectFile> & Pick<ProjectFile, "name">,
): ProjectFile {
  return {
    path: overrides.name,
    type: "file",
    size: 1024,
    mtime: Date.now(),
    kind: "html",
    mime: "text/html",
    ...overrides,
  };
}

function generateFiles(count: number): ProjectFile[] {
  const kinds: ProjectFileKind[] = [
    "html",
    "image",
    "sketch",
    "text",
    "code",
    "pdf",
  ];
  return Array.from({ length: count }, (_, i) => {
    const kind = kinds[i % kinds.length]!;
    return file({
      name: `file-${i + 1}.${extForKind(kind)}`,
      kind,
      size: 1024 * (i + 1),
      mtime: Date.now() - i * 60_000,
      mime: "text/plain",
    });
  });
}

// HTML cards wait for the daemon's offline-preview answer before they
// render; settle that request so assertions see the final card grid.
async function flushHtmlPreviewStatus() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

async function renderPanel(
  files: ProjectFile[],
  overrides: Partial<ComponentProps<typeof DesignFilesPanel>> = {},
) {
  const onOpenFile = vi.fn();
  const onDeleteFiles = vi.fn();
  const onClearUploadError = vi.fn();
  const result = render(
    <DesignFilesPanel
      projectId="test-project"
      files={files}
      liveArtifacts={[]}
      onRefreshFiles={vi.fn()}
      onOpenFile={onOpenFile}
      onOpenLiveArtifact={vi.fn()}
      onRenameFile={vi.fn()}
      onDeleteFile={vi.fn()}
      onDeleteFiles={onDeleteFiles}
      onUpload={vi.fn()}
      onUploadFiles={vi.fn()}
      onPaste={vi.fn()}
      onNewSketch={vi.fn()}
      onClearUploadError={onClearUploadError}
      {...overrides}
    />,
  );
  await flushHtmlPreviewStatus();
  return { ...result, onDeleteFiles, onOpenFile, onClearUploadError };
}

// The panel shows one group at a time behind the category tab bar; a tab only
// exists when its group has content at the current directory level.
function tabLabels(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".df-tab")).map(
    (el) => el.textContent ?? "",
  );
}

function clickTab(id: string) {
  fireEvent.click(screen.getByTestId(`design-files-tab-${id}`));
}

describe("DesignFilesPanel sections", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows a skeleton card per pending page and hides the Pages count until every answer arrives", async () => {
    let answerPreviewStatus!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      answerPreviewStatus = resolve;
    })));
    try {
      await renderPanel([file({ name: "page.html" })]);

      const pagesTab = screen.getByTestId("design-files-tab-cat:html");
      expect(pagesTab.querySelector("[data-filter-count]")).toBeNull();
      expect(screen.getByTestId("design-file-skeleton-page.html")).toBeTruthy();
      expect(screen.queryByTestId("design-file-row-page.html")).toBeNull();

      answerPreviewStatus(Response.json({ status: { "page.html": true } }));
      await flushHtmlPreviewStatus();

      expect(screen.queryByTestId("design-file-skeleton-page.html")).toBeNull();
      expect(screen.getByTestId("design-file-row-page.html")).toBeTruthy();
      expect(pagesTab.querySelector("[data-filter-count]")?.textContent).toBe("1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows business files through the existing categories without resource-management controls", async () => {
    await renderPanel([
      file({ name: 'app/index.html' }),
      file({ name: 'app/public/component-preview.svg', kind: 'sketch' }),
      file({ name: 'app/main.js', kind: 'code' }),
      file({ name: 'proposal.md', kind: 'text' }),
    ]);
    expect(tabLabels().join(' ')).toContain('Code');
    expect(tabLabels().join(' ')).toContain('Images');
    expect(screen.queryByRole('button', { name: 'Deliverables' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'All files' })).toBeNull();
    expect(screen.queryByText('Runtime resources')).toBeNull();
    clickTab('cat:code');
    expect(screen.getByText('app/main')).toBeTruthy();
  });

  it("shows compiled artifact pages while hiding their referenced resources", async () => {
    await renderPanel([
      file({ name: 'preview-dist/index.html' }),
      file({ name: 'dist/detail.html' }),
      file({ name: 'dist/vendor/app.js', kind: 'code', mime: 'text/javascript' }),
      file({ name: 'dist/images/logo.png', kind: 'image', mime: 'image/png' }),
      file({ name: 'source/logo.png', kind: 'image', mime: 'image/png' }),
    ]);

    expect(screen.getByTestId('design-file-row-preview-dist/index.html')).toBeTruthy();
    expect(screen.getByTestId('design-file-row-dist/detail.html')).toBeTruthy();
    expect(tabLabels().join(' ')).not.toContain('Code');
    expect(screen.queryByTestId('design-file-row-dist/vendor/app.js')).toBeNull();
    clickTab('cat:image');
    expect(screen.getByTestId('design-file-row-source/logo.png')).toBeTruthy();
    expect(screen.queryByTestId('design-file-row-dist/images/logo.png')).toBeNull();
  });

  it("shows the running preview service first with a live frame and current URL", async () => {
    const onOpenPreviewService = vi.fn();
    const onCapturePreviewCover = vi.fn();
    const onPreviewServiceFrameReady = vi.fn();
    const { rerender } = await renderPanel([], {
      previewService: { url: "http://127.0.0.1:4173/", instanceKey: "1:instance-a" },
      onOpenPreviewService,
      onCapturePreviewCover,
      onPreviewServiceFrameReady,
    });

    expect(tabLabels()[0]?.startsWith("Pages")).toBe(true);
    expect(screen.getByTestId("design-files-tab-cat:html")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const serviceThumb = (): HTMLElement => (
      screen.getByTestId("design-files-preview-service-card").querySelector<HTMLElement>(".df-card-thumb")!
    );
    // The cover position shimmers until the live frame has loaded; the
    // project cover no longer stands in underneath.
    expect(serviceThumb().querySelector(".df-image-skeleton")).toBeTruthy();
    expect(serviceThumb().querySelector(".df-preview-service-cover")).toBeNull();
    const frame = document.querySelector<HTMLIFrameElement>(".df-preview-service-frame");
    expect(frame?.getAttribute("src")).toBe("http://127.0.0.1:4173/");
    expect(frame?.getAttribute("data-ready")).toBeNull();
    fireEvent.load(frame!);
    expect(frame?.getAttribute("data-ready")).toBe("true");
    expect(serviceThumb().querySelector(".df-image-skeleton")).toBeNull();
    // A rendered frame is the moment a fresh cover is worth capturing.
    expect(onPreviewServiceFrameReady).toHaveBeenCalledWith("1:instance-a");
    expect(screen.getByText("Local preview service")).toBeTruthy();
    expect(screen.getByText("http://127.0.0.1:4173/")).toBeTruthy();

    fireEvent.click(screen.getByTestId("design-files-preview-service-card").querySelector(".df-card-thumb")!);
    expect(onOpenPreviewService).toHaveBeenCalledWith("http://127.0.0.1:4173/");
    expect(onCapturePreviewCover).toHaveBeenCalledOnce();

    rerender(
      <DesignFilesPanel
        projectId="test-project"
        previewService={{ url: "http://127.0.0.1:4174/", instanceKey: "2:instance-b" }}
        onOpenPreviewService={onOpenPreviewService}
        onCapturePreviewCover={onCapturePreviewCover}
        onPreviewServiceFrameReady={onPreviewServiceFrameReady}
        files={[]}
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
      />,
    );
    expect(screen.getByText("http://127.0.0.1:4174/")).toBeTruthy();
    // A restart remounts the frame, so the card reloads by itself.
    const restarted = document.querySelector<HTMLIFrameElement>(".df-preview-service-frame");
    expect(restarted?.getAttribute("src")).toBe("http://127.0.0.1:4174/");
    expect(restarted).not.toBe(frame);
    expect(restarted?.getAttribute("data-ready")).toBeNull();
    expect(serviceThumb().querySelector(".df-image-skeleton")).toBeTruthy();
    fireEvent.load(restarted!);
    expect(onPreviewServiceFrameReady).toHaveBeenLastCalledWith("2:instance-b");
  });

  it("combines service, live dashboard and HTML in Pages and preserves their open targets", async () => {
    const onOpenLiveArtifact = vi.fn();
    await renderPanel([file({ name: "home.html" })], {
      previewService: { url: "http://127.0.0.1:4173/", instanceKey: "1:instance-a" },
      onOpenLiveArtifact,
      liveArtifacts: [{
        kind: "live-artifact", tabId: "live:sales", artifactId: "sales",
        projectId: "test-project", title: "Sales", slug: "sales",
        status: "active", refreshStatus: "idle", pinned: false,
        preview: { type: "html", entry: "index.html" }, hasDocument: true,
        updatedAt: "2026-01-01T00:00:00Z",
      }],
    });
    expect(tabLabels()).toEqual(["Pages3"]);
    const grid = document.querySelector(".df-card-grid")!;
    expect(grid.children[0]).toBe(screen.getByTestId("design-files-preview-service-card"));
    expect(grid.children[1]).toHaveTextContent("Sales (Live artifact)");
    expect(grid.children[2]).toBe(screen.getByTestId("design-file-row-home.html"));
    fireEvent.click(screen.getByRole("button", { name: /Sales/ }));
    expect(onOpenLiveArtifact).toHaveBeenCalledWith("live:sales");
  });

  it("falls back to the project cover when the live frame fails, then to its initial", async () => {
    await renderPanel([], {
      previewService: { url: "http://127.0.0.1:4173/", instanceKey: "1:instance-a" },
      projectName: "design studio",
      onOpenPreviewService: vi.fn(),
    });

    const frame = document.querySelector<HTMLIFrameElement>(".df-preview-service-frame");
    fireEvent.error(frame!);

    const cover = document.querySelector<HTMLImageElement>(".df-preview-service-cover");
    expect(cover).toBeTruthy();
    expect(document.querySelector(".df-image-skeleton")).toBeNull();
    fireEvent.error(cover!);

    const fallback = document.querySelector<HTMLElement>(".df-preview-service-fallback");
    expect(fallback?.textContent).toBe("D");
  });

  it("keeps the cover card while the service is stopped and drops it without a service", async () => {
    const onOpenPreviewService = vi.fn();
    const { rerender } = await renderPanel([], {
      previewService: { url: "http://127.0.0.1:4173/", instanceKey: "1:instance-a" },
      onOpenPreviewService,
    });
    expect(screen.getByTestId("design-files-tab-cat:html")).toBeTruthy();

    rerender(
      <DesignFilesPanel
        projectId="test-project"
        previewService={{ url: null, instanceKey: "1:instance-a" }}
        onOpenPreviewService={onOpenPreviewService}
        files={[]}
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
        onOpenBrowser={vi.fn()}
        onCreateDesignSystemFromProject={vi.fn()}
      />,
    );

    const card = screen.getByTestId("design-files-preview-service-card");
    expect(card.querySelector(".df-preview-service-frame")).toBeNull();
    expect(card.querySelector(".df-preview-service-cover")).toBeTruthy();
    expect(screen.getByText("Not running")).toBeTruthy();
    fireEvent.click(card.querySelector(".df-card-thumb")!);
    expect(onOpenPreviewService).not.toHaveBeenCalled();

    rerender(
      <DesignFilesPanel
        projectId="test-project"
        previewService={null}
        onOpenPreviewService={onOpenPreviewService}
        files={[]}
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
      />,
    );

    expect(screen.queryByTestId("design-files-tab-cat:html")).toBeNull();
    expect(screen.queryByTestId("design-files-preview-service-card")).toBeNull();
    expect(screen.getByTestId("design-files-empty")).toBeTruthy();
  });

  it("orders ten categories and keeps design sources under Other", async () => {
    await renderPanel([
      file({ name: "kit.fig", kind: "binary" }),
      file({ name: "kit.sketch", kind: "binary" }),
      file({ name: "sketch-draft.png", kind: "sketch" }),
      file({ name: "draft.sketch.json", kind: "sketch" }),
      file({ name: "index.html" }),
      file({ name: "notes.md", kind: "text" }),
      file({ name: "brief.docx", kind: "document" }),
      file({ name: "report.pdf", kind: "pdf" }),
      file({ name: "pitch.pptx", kind: "presentation" }),
      file({ name: "data.xlsx", kind: "spreadsheet" }),
      file({ name: "clip.mp4", kind: "video" }),
      file({ name: "clip.wav", kind: "audio" }),
      file({ name: "style.scss", kind: "binary" }),
    ]);
    expect(tabLabels()).toEqual([
      "Pages1", "Sketches1", "Images1", "Documents3", "Presentation1",
      "Spreadsheet1", "Video1", "Audio1", "Code1", "Other2",
    ]);
    clickTab("cat:document");
    expect(screen.getByTestId("design-file-row-report.pdf").querySelector(".df-row-sub")).toHaveTextContent("PDF");
    expect(screen.getByText("Text")).toBeTruthy();
    clickTab("cat:binary");
    expect(screen.getByTestId("design-file-row-kit.fig")).toBeTruthy();
    expect(screen.getByTestId("design-file-row-kit.sketch")).toBeTruthy();
  });

  it("filters mixed image thumbnails without losing original open paths", async () => {
    const { onOpenFile } = await renderPanel([
      file({ name: "sketch-1.png", kind: "sketch" }),
      file({ name: "assets/sketch-2.jpg", kind: "image" }),
      file({ name: "assets/logo.SVG", kind: "sketch" }),
    ]);
    clickTab("cat:image");
    const filters = within(screen.getByRole("group", { name: "Images" }));
    const all = filters.getByRole("button", { name: /All\s*3/ });
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelectorAll(".df-card-thumb img")).toHaveLength(3);
    fireEvent.click(filters.getByRole("button", { name: /Vector\s*1/ }));
    expect(document.querySelectorAll(".df-card-thumb img")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("design-file-row-assets/logo.SVG").querySelector("img")!);
    expect(onOpenFile).toHaveBeenCalledWith("assets/logo.SVG");
    fireEvent.click(filters.getByRole("button", { name: /Raster\s*2/ }));
    expect(screen.queryByTestId("design-file-row-assets/logo.SVG")).toBeNull();
    expect(document.querySelectorAll(".df-card-thumb img")).toHaveLength(2);
    fireEvent.click(all);
    expect(document.querySelectorAll(".df-card-thumb img")).toHaveLength(3);
  });

  it("opens editable sketches and videos from preview cards", async () => {
    const { onOpenFile } = await renderPanel([
      file({ name: "draft.sketch.json", kind: "sketch", mime: "application/json" }),
      file({ name: "clip.mp4", kind: "video", mime: "video/mp4" }),
    ]);
    fireEvent.click(screen.getByTestId("sketch-preview-svg"));
    expect(onOpenFile).toHaveBeenCalledWith("draft.sketch.json");
    clickTab("cat:video");
    const clip = screen.getByTestId("design-file-row-clip.mp4");
    const video = clip.querySelector("video")!;
    expect(video.getAttribute("src")).toContain("clip.mp4");
    expect(video.autoplay).toBe(false);
    fireEvent.click(video);
    expect(onOpenFile).toHaveBeenCalledWith("clip.mp4");
    expect(screen.getByTestId("design-file-menu-clip.mp4")).toBeTruthy();
  });

  it("lists a plugin once under Folders with its actions and nested navigation", async () => {
    await renderPanel([
      file({ name: "kit/open-design.json", kind: "code" }),
      file({ name: "kit/SKILL.md", kind: "text" }),
    ], { onPluginFolderAgentAction: vi.fn() });
    expect(tabLabels()).toEqual(["Folders1", "Documents1", "Code1"]);
    expect(screen.getByTestId("design-plugin-folder-install-kit")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^kit\b/ }));
    expect(screen.queryByTestId("design-plugin-folder-install-kit")).toBeNull();
    expect(screen.getByTestId("design-file-row-kit/SKILL.md")).toBeTruthy();
  });

  it("groups Vue components with code and preserves the Vue subtitle", async () => {
    await renderPanel([
      file({ name: 'src/App.vue', kind: 'vue', mime: 'text/x-vue; charset=utf-8' }),
    ]);

    expect(tabLabels().join(' ')).toContain('Code');
    clickTab('cat:code');
    expect(screen.getByText('Vue')).toBeTruthy();
    expect(screen.getByText('src/App')).toBeTruthy();
  });

  it("does not show grouping, sort, filter, or pagination chrome", async () => {
    await renderPanel(generateFiles(60));

    expect(screen.queryByRole("group", { name: "Group by" })).toBeNull();
    expect(document.querySelector(".df-table")).toBeNull();
    expect(document.querySelector(".df-th-sortable")).toBeNull();
    expect(document.querySelector(".df-kind-filter")).toBeNull();
    expect(document.querySelector(".df-pagination")).toBeNull();
    expect(document.querySelector(".df-page-btn")).toBeNull();
  });

  it("renders a single-line toolbar with no up/refresh buttons, and no new-document/upload actions once files exist", async () => {
    await renderPanel([file({ name: "page.html", kind: "html" })]);

    expect(document.querySelector(".df-topbar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(document.querySelector(".df-up-btn")).toBeNull();
    expect(document.querySelector(".df-refresh-control")).toBeNull();
    // New-document / upload moved into the empty state only; see below.
    expect(screen.queryByTestId("design-files-upload-trigger")).toBeNull();
    expect(screen.queryByTestId("design-files-empty-new-document")).toBeNull();
  });

  it("shows prioritized project starter actions in the empty state", async () => {
    const onNewSketch = vi.fn();
    const onOpenBrowser = vi.fn();
    const onPaste = vi.fn();
    const onUpload = vi.fn();

    await renderPanel([], {
      onNewSketch,
      onOpenBrowser,
      onPaste,
      onUpload,
    });

    fireEvent.click(screen.getByTestId("design-files-empty-new-sketch"));
    fireEvent.click(screen.getByTestId("design-files-empty-open-browser"));
    expect(screen.queryByTestId("design-files-empty-create-design-system")).toBeNull();
    fireEvent.click(screen.getByTestId("design-files-empty-new-document"));
    fireEvent.click(screen.getByTestId("design-files-upload-trigger"));

    expect(onNewSketch).toHaveBeenCalledTimes(1);
    expect(onOpenBrowser).toHaveBeenCalledTimes(1);
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(onUpload).toHaveBeenCalledTimes(1);
  });

  it("keeps empty-state actions visible but disables mutations for read-only shared viewers", async () => {
    const onNewSketch = vi.fn();
    const onOpenBrowser = vi.fn();
    const onPaste = vi.fn();
    const onUpload = vi.fn();

    await renderPanel([], {
      viewerOnly: true,
      onNewSketch,
      onOpenBrowser,
      onPaste,
      onUpload,
    });

    const mutationButtons = [
      screen.getByTestId("design-files-empty-new-sketch"),
      screen.getByTestId("design-files-empty-new-document"),
      screen.getByTestId("design-files-upload-trigger"),
    ];
    for (const button of mutationButtons) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute(
        "title",
        "Shared task is read-only: you can comment, but cannot edit or export.",
      );
      fireEvent.click(button);
    }

    expect(onNewSketch).not.toHaveBeenCalled();
    expect(onPaste).not.toHaveBeenCalled();
    expect(onUpload).not.toHaveBeenCalled();

    const openBrowser = screen.getByTestId("design-files-empty-open-browser");
    expect(openBrowser).not.toBeDisabled();
    fireEvent.click(openBrowser);
    expect(onOpenBrowser).toHaveBeenCalledTimes(1);
  });

  it("groups files into category tabs and shows one group at a time", async () => {
    await renderPanel([
      file({ name: "page.html", kind: "html", mime: "text/html" }),
      file({ name: "chart.png", kind: "image", mime: "image/png" }),
    ]);

    const labels = tabLabels();
    expect(labels.some((text) => text.includes("Pages"))).toBe(true);
    expect(labels.some((text) => text.includes("Images"))).toBe(true);
    // Pages is the default tab; other groups render after picking their tab.
    expect(screen.getByTestId("design-file-row-page.html")).toBeTruthy();
    expect(screen.queryByTestId("design-file-row-chart.png")).toBeNull();
    clickTab("cat:image");
    expect(screen.getByTestId("design-file-row-chart.png")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Raster/ })).toBeNull();
    expect(screen.queryByTestId("design-file-row-page.html")).toBeNull();
  });

  it("filters mixed code by subtype with counts and distinct row icons", async () => {
    const names = ["main.ts", "App.vue", "theme.scss", "config.json"];
    await renderPanel([
      file({ name: "main.ts", kind: "code" }),
      file({ name: "App.vue", kind: "vue" }),
      file({ name: "theme.scss", kind: "binary" }),
      file({ name: "config.json", kind: "code" }),
    ]);
    const filters = screen.getByRole("group", { name: "Code" }).querySelectorAll("button");
    expect(Array.from(filters, button => button.textContent)).toEqual([
      "All4", "Scripts1", "Vue1", "Stylesheet1", "JSON1",
    ]);
    const icons = names.map(name =>
      screen.getByTestId("design-file-row-" + name).querySelector(".df-row-icon svg")?.innerHTML);
    expect(icons.every(Boolean)).toBe(true);
    expect(new Set(icons).size).toBe(4);
    names.forEach((name, i) => {
      fireEvent.click(filters[i + 1]!);
      expect(screen.getByTestId(/^design-file-row-/).getAttribute("data-testid")).toBe("design-file-row-" + name);
    });
    fireEvent.click(filters[0]!);
    expect(screen.getAllByTestId(/^design-file-row-/)).toHaveLength(4);
  });

  it("groups stylesheets with code and keeps their own subtitles", async () => {
    await renderPanel([
      file({ name: "styles.css", kind: "code", mime: "text/css" }),
      file({ name: "app.ts", kind: "code", mime: "text/typescript" }),
    ]);

    expect(tabLabels()).toEqual(["Code2"]);
    const cssRow = screen.getByTestId("design-file-row-styles.css");
    expect(cssRow.querySelector(".df-row-sub")?.textContent).toBe("Stylesheet");
    const tsRow = screen.getByTestId("design-file-row-app.ts");
    expect(tsRow.querySelector(".df-row-sub")?.textContent).toBe("Script");
  });

  it('shows the file size beside the modified time while preserving the type subtitle', async () => {
    // Images now render as bare masonry cards without a meta strip, so the
    // list-row size/subtitle contract is asserted on a stylesheet file, which
    // still renders as a compact row.
    await renderPanel([
      file({ name: 'styles.css', kind: 'code', mime: 'text/css', size: 4096 }),
    ]);

    const row = screen.getByTestId('design-file-row-styles.css');
    expect(row.querySelector('.df-row-sub')?.textContent).toBe('Stylesheet');
    expect(row.querySelector('.df-row-size')?.textContent).toBe('4.0 KB');
  });

  // #5517 removed the always-on footer drop-hint strip and its rotating
  // useful-info tip; drag & drop still works via the df-drop-overlay, which
  // the drag-and-drop suite above covers.
  it("renders no footer info strip", async () => {
    await renderPanel([file({ name: "page.html", kind: "html" })]);

    expect(document.querySelector(".df-footer-info")).toBeNull();
    expect(document.querySelector(".df-drop-hint")).toBeNull();
  });
});

describe("DesignFilesPanel large list", () => {
  afterEach(() => cleanup());

  it("renders every entry of the active tab at once (no pagination)", async () => {
    const { container } = await renderPanel(generateFiles(500));
    // 500 files cycle through 6 kinds; the default Pages tab holds the
    // ⌈500/6⌉ = 84 html files, all rendered as page cards without pagination.
    expect(container.querySelectorAll(".df-card-grid .df-card").length).toBe(84);
    expect(document.querySelector(".df-pagination")).toBeNull();
  });

  it("renders 500 files within a reasonable time", async () => {
    const files = generateFiles(500);
    const start = performance.now();
    await renderPanel(files);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(2000);
  });
});

describe("DesignFilesPanel selection", () => {
  afterEach(() => cleanup());

  it("shows the batch bar and passes every selected file to batch delete", async () => {
    const files = generateFiles(3);
    const { container, onDeleteFiles } = await renderPanel(files);

    // Selection spans category tabs: pick one file on the default Pages tab
    // and a second one behind the Images tab. Both categories render as cards
    // with the floating check chip.
    fireEvent.click(screen.getByRole("checkbox", { name: "file-1.html" }));
    clickTab("cat:image");
    fireEvent.click(screen.getByRole("checkbox", { name: "file-2.png" }));

    expect(
      screen.getByTestId("design-files-batch-bar").querySelector(".df-batch-count"),
    ).toHaveTextContent(/^2 selected$/);

    fireEvent.click(
      container.querySelector('[data-testid="design-files-batch-delete"]')!,
    );
    expect(onDeleteFiles).toHaveBeenCalledTimes(1);
    expect(onDeleteFiles).toHaveBeenCalledWith(["file-1.html", "file-2.png"]);
  });

  it("sends the project-pinned Workspace identity on batch archive download", async () => {
    const workspaceContext = workspaceContextFixture({
      workspaceId: "workspace-a",
      workspaceMemberId: "member-a",
    });
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response("zip", {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="project.zip"',
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:test"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    const files = [file({ name: "page.html", kind: "html" })];
    const { container } = render(
      <CollabProvider
        value={{
          workspaceContext,
          workspaceContextLoading: false,
          enabled: true,
          member: null,
          present: [],
          publishedVersion: null,
          syncState: null,
          viewerOnly: false,
          writerAuthority: 'allowed',
          isOwner: true,
          isEffectiveOwner: true,
          isSharedNonOwner: false,
          ownerDisplayName: null,
          ownerRole: null,
          downloadPending: false,
          reportChange: vi.fn(),
          requestPublish: vi.fn(),
          refreshPresence: vi.fn(),
          checkStatusNow: vi.fn(),
        }}
      >
        <DesignFilesPanel
          projectId="test-project"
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
        />
      </CollabProvider>,
    );
    await flushHtmlPreviewStatus();

    fireEvent.click(screen.getByRole("checkbox", { name: "page.html" }));
    fireEvent.click(
      container.querySelector('[data-testid="design-files-batch-bar"] button')!,
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).endsWith("/archive/batch"),
        ),
      ).toBe(true);
    });
    const archiveCall = fetchMock.mock.calls.find(([input]) =>
      String(input).endsWith("/archive/batch"),
    );
    expect(archiveCall).toBeTruthy();
    const [, init] = archiveCall!;
    const headers = new Headers(init?.headers);
    expect(headers.get("x-od-workspace-id")).toBe("workspace-a");
    expect(headers.get("x-od-workspace-member-id")).toBe("member-a");
  });

  it.each([
    ["html", "page.html"],
    ["sketch", "draft.sketch.json"],
    ["image", "cover.png"],
    ["video", "clip.mp4"],
    ["text", "notes.txt"],
    ["binary", "source.fig"],
  ] as const)("toggles the named %s checkbox independently of opening the file", async (kind, name) => {
    const { onOpenFile } = await renderPanel([file({ name, kind })], { sketches: {} });
    const check = screen.getByRole("checkbox", { name });
    expect(check).not.toBeChecked();
    fireEvent.click(check);
    expect(check).toBeChecked();
    expect(screen.getByTestId("design-files-batch-bar")).toBeTruthy();
    fireEvent.click(check);
    expect(check).not.toBeChecked();
    expect(screen.queryByTestId("design-files-batch-bar")).toBeNull();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("does not open files from card controls", async () => {
    const files = generateFiles(1);
    const { container, onOpenFile } = await renderPanel(files);
    const card = container.querySelector(".df-card")!;

    fireEvent.click(screen.getByRole("checkbox"));
    expect(onOpenFile).not.toHaveBeenCalled();

    fireEvent.click(card.querySelector(".df-row-menu")!);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("copies the local file path from the row menu", async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const { container } = await renderPanel([
        file({
          name: "alpha.html",
          localPath: "/tmp/open-design/projects/test-project/alpha.html",
        }),
      ]);

      fireEvent.click(screen.getByTestId("design-file-menu-alpha.html"));
      fireEvent.click(
        screen.getByRole("button", { name: "Copy local file path" }),
      );

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(
          "/tmp/open-design/projects/test-project/alpha.html",
        );
      });
      // The panel has no detail pane — copying a path never opens one.
      expect(container.querySelector(".df-preview")).toBeNull();
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });

  // #5517 contract: the card grid IS the preview surface, so one click on the
  // thumb opens the page in a workspace tab. There is no detail pane and no
  // double-click step.
  it("opens the file from a single click on the card thumb", async () => {
    const files = generateFiles(1);
    const { container, onOpenFile } = await renderPanel(files);
    const card = container.querySelector(".df-card")!;

    fireEvent.click(card.querySelector(".df-card-thumb")!);
    expect(onOpenFile).toHaveBeenCalledWith("file-1.html");
    expect(container.querySelector(".df-preview")).toBeNull();
  });

  it("opens the image from a single click on its masonry card", async () => {
    const { container, onOpenFile } = await renderPanel([
      file({ name: "shot.png", kind: "image", mime: "image/png" }),
    ]);
    clickTab("cat:image");

    fireEvent.click(container.querySelector(".df-card--image .df-card-thumb")!);
    expect(onOpenFile).toHaveBeenCalledWith("shot.png");
    expect(container.querySelector(".df-preview")).toBeNull();
  });

  it.each([
    ["assets/cover.v2.png", "image", "cover.v2.png"],
    ["icons/首页背景图.SVG", "sketch", "首页背景图.SVG"],
  ] as const)("shows the filename and toggles the image menu without opening %s", async (name, kind, label) => {
    const { onOpenFile } = await renderPanel([file({ name, kind })]);
    clickTab("cat:image");
    const card = screen.getByTestId(`design-file-row-${name}`);
    expect(card).toHaveTextContent(label);
    expect(card).not.toHaveTextContent(name);
    const menu = screen.getByTestId(`design-file-menu-${name}`);
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("design-file-menu-popover")).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("reserves a full thumbnail skeleton until masonry image bytes load", async () => {
    const { container } = await renderPanel([
      file({ name: "slow-shot.png", kind: "image", mime: "image/png" }),
    ]);
    clickTab("cat:image");

    const thumb = container.querySelector<HTMLButtonElement>(
      ".df-card--image .df-card-thumb",
    );
    const image = thumb?.querySelector<HTMLImageElement>("img");
    expect(thumb?.dataset.imageStatus).toBe("loading");
    expect(thumb?.querySelector(".df-image-skeleton")).toBeTruthy();

    fireEvent.load(image!);
    expect(thumb?.dataset.imageStatus).toBe("loaded");
    expect(thumb?.querySelector(".df-image-skeleton")).toBeNull();
  });

  it("opens the file from a single click on a list row's name", async () => {
    const { container, onOpenFile } = await renderPanel([
      file({ name: "notes.txt", kind: "text", mime: "text/plain" }),
    ]);

    fireEvent.click(container.querySelector(".df-file-row .df-row-name-btn")!);
    expect(onOpenFile).toHaveBeenCalledWith("notes.txt");
    expect(container.querySelector(".df-preview")).toBeNull();
  });

  // The card's name button is the inline-rename entry point for editors, and
  // stays a plain open target for read-only viewers (who have no rename path).
  it("shows and edits the page name without the extension, then saves with the original format", async () => {
    const onRenameFile = vi.fn(async (_from: string, to: string) => file({ name: to }));
    const { container, onOpenFile } = await renderPanel([file({ name: "corporate-website.html" })], { onRenameFile });

    const name = container.querySelector(".df-card-name")!;
    expect(name.textContent).toBe("corporate-website");
    expect(name.getAttribute("title")).toBe("corporate-website.html");
    fireEvent.click(name);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("corporate-website");
    expect(onOpenFile).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "corporate.v2.png" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameFile).toHaveBeenCalledWith("corporate-website.html", "corporate.v2.png.html");
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  });

  it.each([
    ["design.v2/cover.sketch.json", "cover", "Cover.v3.SKETCH.JSON", "design.v2/Cover.v3.sketch.json", "sketch"],
    ["design.v2/README", "README", "NOTES", "design.v2/NOTES", "text"],
    ["design.v2/.gitignore", ".gitignore", "ignore", "design.v2/ignore", "text"],
    ["design.v2/cover.png", "cover", "Cover", "design.v2/Cover.png", "image"],
  ] as const)("renames %s from the file menu without changing its folder or format", async (from, baseName, draft, to, kind) => {
    const onRenameFile = vi.fn(async (_from: string, name: string) => file({ name, kind }));
    await renderPanel([file({ name: from, kind })], { onRenameFile });
    clickTab(`cat:${kind === "text" ? "document" : kind}`);

    fireEvent.click(screen.getByTestId(`design-file-menu-${from}`));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe(baseName);
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameFile).toHaveBeenCalledWith(from, to);
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  });

  it("opens instead of renaming from the card name for read-only viewers", async () => {
    const files = generateFiles(1);
    const { container, onOpenFile } = await renderPanel(files, { viewerOnly: true });

    fireEvent.click(container.querySelector(".df-card-name-btn")!);
    expect(container.querySelector(".df-rename-input")).toBeNull();
    expect(onOpenFile).toHaveBeenCalledWith("file-1.html");
  });
});

describe("DesignFilesPanel page thumbnails", () => {
  afterEach(() => cleanup());

  it.each([
    ["small", 16 * 1024],
    ["large", 2 * 1024 * 1024],
  ])(
    "directly URL-loads %s task HTML thumbnails without fetching their source",
    async (_label, size) => {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(
        JSON.stringify({ status: { "page.html": true } }),
        { status: 200 },
      ));
      vi.stubGlobal("fetch", fetchMock);
      const mtime = 1700000000000;
      const { container } = await renderPanel([
        file({
          name: "page.html",
          kind: "html",
          mime: "text/html",
          size,
          mtime,
        }),
      ]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]![0])).toBe(
        "/api/projects/test-project/files/html-preview-status?files=page.html",
      );
      const iframe = container.querySelector<HTMLIFrameElement>(
        ".df-card-thumb iframe",
      );
      expect(iframe).toBeTruthy();
      expect(iframe?.getAttribute("src")).toBe(
        `/api/projects/test-project/raw/page.html?v=${mtime}&odPreviewBridge=base`,
      );
      expect(iframe?.getAttribute("loading")).toBe("lazy");
      expect(iframe?.getAttribute("sandbox")).toBe(
        "allow-scripts allow-downloads",
      );
      expect(iframe?.getAttribute("srcdoc")).toBeNull();
      expect(iframe?.style.width).toBe("1200px");
      expect(iframe?.style.height).toBe("675px");
      expect(container.querySelector(".df-preview-placeholder")).toBeNull();

      // The cover position shimmers until the iframe reports its first load.
      const cover = container.querySelector(".df-card-thumb .df-thumb-scale-host");
      expect(cover?.querySelector(".df-image-skeleton")).toBeTruthy();
      expect(iframe?.getAttribute("data-ready")).toBeNull();
      fireEvent.load(iframe!);
      expect(cover?.querySelector(".df-image-skeleton")).toBeNull();
      expect(iframe?.getAttribute("data-ready")).toBe("true");
    },
  );

  it("directly URL-loads a compiled output page thumbnail", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(
      JSON.stringify({ status: { "preview-dist/index.html": true } }),
      { status: 200 },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const mtime = 1700000000000;
    const { container } = await renderPanel([
      file({
        name: "preview-dist/index.html",
        kind: "html",
        mime: "text/html",
        size: 2 * 1024 * 1024,
        mtime,
      }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/files/html-preview-status");
    const iframe = container.querySelector<HTMLIFrameElement>(
      ".df-card-thumb iframe",
    );
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute("src")).toBe(
      `/api/projects/test-project/raw/preview-dist/index.html?v=${mtime}&odPreviewBridge=base`,
    );
    expect(container.querySelector(".df-preview-placeholder")).toBeNull();
  });

  it("hides only module pages while showing static failures in any source directory", async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({
        status: {
          "root-module.html": false,
          "src/module.html": false,
          "src/static-failure.html": false,
          "src/page.html": true,
          "ok.html": true,
        },
        moduleHtml: {
          "root-module.html": true,
          "src/module.html": true,
          "src/static-failure.html": false,
          "src/page.html": false,
          "ok.html": false,
        },
      }),
      { status: 200 },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await renderPanel([
      file({ name: "root-module.html", kind: "html", mime: "text/html" }),
      file({ name: "src/module.html", kind: "html", mime: "text/html" }),
      file({ name: "src/static-failure.html", kind: "html", mime: "text/html" }),
      file({ name: "src/page.html", kind: "html", mime: "text/html" }),
      file({ name: "ok.html", kind: "html", mime: "text/html" }),
    ]);

    await waitFor(() => expect(screen.getByTestId("design-file-row-src/static-failure.html")).toBeTruthy());
    const staticFailure = screen.getByTestId("design-file-row-src/static-failure.html");
    const failingThumb = staticFailure.querySelector(".df-card-thumb");
    expect(failingThumb?.classList.contains("df-card-thumb--unavailable")).toBe(true);
    expect(failingThumb?.querySelector(".df-html-unavailable-icon")).toBeTruthy();
    expect(failingThumb?.querySelector("iframe")).toBeNull();
    expect(screen.queryByTestId("design-file-row-root-module.html")).toBeNull();
    expect(screen.queryByTestId("design-file-row-src/module.html")).toBeNull();
    expect(screen.getByTestId("design-file-row-src/page.html")).toBeTruthy();
    expect(screen.getByTestId("design-file-row-ok.html")).toBeTruthy();
  });

  it("keeps service-dependent pages openable and distinguishes them from offline pages", async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ status: { "broken.html": false, "ok.html": true } }),
      { status: 200 },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const { onOpenFile } = await renderPanel([
      file({ name: "broken.html", kind: "html", mime: "text/html" }),
      file({ name: "ok.html", kind: "html", mime: "text/html" }),
    ]);

    const card = await screen.findByTestId("design-file-row-broken.html");
    expect(card.textContent).toContain("Requires preview service");
    expect(screen.getByTestId("design-file-row-ok.html").textContent).not.toContain("Requires preview service");
    fireEvent.click(card.querySelector(".df-card-thumb")!);
    expect(onOpenFile).toHaveBeenCalledWith("broken.html");
  });

  it("batches completed module deliverables and reuses bitmaps when returning to Pages", async () => {
    const names = ["index.html", "business/home.html"];
    const modules = Object.fromEntries(names.map(name => [name, true]));
    const request = vi.fn(async (url: string) => {
      if (url.includes("/files/html-thumbnails?")) {
        return Response.json({ thumbnails: Object.fromEntries(names.map(name => [name, "data:image/png;base64,AA=="])) });
      }
      return Response.json({ status: Object.fromEntries(names.map(name => [name, false])), moduleHtml: modules });
    });
    vi.stubGlobal("fetch", request);
    await renderPanel([
      ...names.map(name => file({ name, artifactManifest: {
        version: 1, kind: "html", entry: name, title: name, renderer: "html", status: "complete", exports: ["html"],
      } })),
      file({ name: "asset.png", kind: "image", mime: "image/png" }),
    ]);
    const verify = async () => {
      for (const name of names) {
        const card = await screen.findByTestId("design-file-row-" + name);
        await waitFor(() => expect(card.querySelector("img")).toBeTruthy());
        expect(card.querySelector("iframe")).toBeNull();
        fireEvent.load(card.querySelector("img")!);
        expect(card.querySelector("img")!.dataset.ready).toBe("true");
      }
    };
    await verify();
    clickTab("cat:image");
    clickTab("cat:html");
    await verify();
    const loads = request.mock.calls.filter(([url]) => url.includes("/files/html-thumbnails?"));
    expect(loads).toHaveLength(1);
    expect(new URL(loads[0]![0], "http://localhost").searchParams.getAll("files").sort()).toEqual(names.sort());
  });

  it("keeps the service page cover until its own isolated frame reports body content", async () => {
    __resetPreviewIsolationCache();
    const origin = "http://od-preview-01234567890123456789012345678901.localhost:17456";
    const documentUrl = "/api/projects/test-project/preview/lease/index.html";
    const request = vi.fn(async (url: string) => {
      if (url === "/api/preview/isolation") return Response.json({ supported: true, baseOrigin: "http://127.0.0.1:17456" });
      if (url.endsWith("preview-url?file=index.html&runtime=thumbnail")) return Response.json({
        application: { url: origin + "/_od_bootstrap?scope=lease", baseHref: origin + "/_od/lease/", documentUrl },
      });
      return Response.json({ status: { "index.html": false } });
    });
    vi.stubGlobal("fetch", request);
    try {
      await renderPanel([file({ name: "index.html" })]);
      const card = await screen.findByTestId("design-file-row-index.html");
      await waitFor(() => expect(card.querySelector("iframe")).toBeTruthy());
      const frame = card.querySelector("iframe")!;
      const activate = vi.spyOn(frame.contentWindow!, "postMessage");
      fireEvent(window, new MessageEvent("message", {
        source: frame.contentWindow, origin, data: { type: "od:srcdoc-transport-ready" },
      }));
      expect(activate).toHaveBeenCalledWith(expect.objectContaining({
        type: "od:srcdoc-transport-activate", html: expect.stringContaining(origin + "/_od/lease/index.html"),
      }), origin);
      const ready = { type: "od:thumbnail-ready" };
      fireEvent.load(frame);
      fireEvent(window, new MessageEvent("message", { source: window, origin, data: ready }));
      fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, origin: "null", data: ready }));
      expect(frame.dataset.ready).toBeUndefined();
      expect(card.querySelector(".df-card-thumb span")).toBeTruthy();
      fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, origin, data: ready }));
      expect(frame.dataset.ready).toBe("true");
      expect(card.querySelector(".df-card-thumb span")).toBeNull();
      expect(request.mock.calls.some(([url]) => url.endsWith("/developer-tools"))).toBe(false);
    } finally {
      __resetPreviewIsolationCache();
    }
  });

  it("starts the selected HTML, retries failure in place and keeps offline pages in the file viewer", async () => {
    const name = "business/入住 #1.html";
    const onOpenPreviewService = vi.fn();
    const start = vi.fn()
      .mockResolvedValueOnce(Response.json({ status: { preview: { state: "failed", error: "Not ready" } } }))
      .mockResolvedValueOnce(Response.json({ status: { preview: { state: "running", url: "http://127.0.0.1:4210/" } } }));
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith("/developer-tools") ? start(JSON.parse(String(init?.body))) : Response.json({ status: { [name]: false, "ok.html": true } })));
    const { onOpenFile } = await renderPanel([name, "ok.html"].map(name => file({ name, kind: "html", mime: "text/html" })),
      { conversationId: "test-conversation", onOpenPreviewService });
    const card = await screen.findByTestId("design-file-row-" + name);
    fireEvent.click(screen.getByTestId("design-file-row-ok.html").querySelector(".df-card-thumb")!);
    expect(onOpenFile).toHaveBeenCalledWith("ok.html");
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(card.querySelector(".df-card-thumb")!);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(name);
    expect(onOpenPreviewService).not.toHaveBeenCalled();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    const path = "/business/%E5%85%A5%E4%BD%8F%20%231.html";
    await waitFor(() => expect(onOpenPreviewService).toHaveBeenCalledWith("http://127.0.0.1:4210" + path));
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenLastCalledWith({ action: "start", config: { static: true, path } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });

  it("opens each of the five original pages on the running preview server", async () => {
    const names = ["index.html", "business/home.html", "business/stay.html", "business/check.html", "business/asset.html"];
    const status = Object.fromEntries(names.map(name => [name, false]));
    const onOpenPreviewService = vi.fn();
    const request = vi.fn(async (_url: string) => Response.json({ status }));
    vi.stubGlobal("fetch", request);
    const { onOpenFile } = await renderPanel(names.map(name => file({ name, kind: "html", mime: "text/html" })), {
      conversationId: "test-conversation", onOpenPreviewService,
      previewService: { url: "http://127.0.0.1:4173/business/home.html", instanceKey: "2:restart" },
    });
    expect(screen.getByTestId("design-files-preview-service-card")).toBeTruthy();
    for (const name of names) {
      const card = screen.getByTestId(`design-file-row-${name}`);
      expect(card.textContent).toContain("Requires preview service");
      fireEvent.click(card.querySelector(".df-card-thumb")!);
      expect(onOpenPreviewService).toHaveBeenLastCalledWith("http://127.0.0.1:4173/" + name);
    }
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([url]) => url.endsWith("/developer-tools"))).toBe(false);
  });

  it("keeps a known service label on refresh and cancels a duplicate launch when leaving the panel", async () => {
    const onOpenPreviewService = vi.fn();
    const name = "index.html";
    const status = vi.fn()
      .mockResolvedValueOnce(Response.json({ status: { [name]: false } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const start = vi.fn((_signal: AbortSignal) => pending);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) =>
      url.endsWith("/developer-tools") ? start(init.signal!) : status()));
    const { rerender, unmount } = await renderPanel([file({ name, kind: "html", mime: "text/html" })],
      { conversationId: "test-conversation", onOpenPreviewService });
    const card = await screen.findByTestId("design-file-row-" + name);
    const props = {
      projectId: "test-project", conversationId: "test-conversation", onOpenPreviewService,
      files: [file({ name, kind: "html", mime: "text/html" })], liveArtifacts: [],
      onOpenFile: vi.fn(), onOpenLiveArtifact: vi.fn(), onRefreshFiles: vi.fn(),
      onRenameFile: vi.fn(), onDeleteFile: vi.fn(), onDeleteFiles: vi.fn(),
      onUpload: vi.fn(), onUploadFiles: vi.fn(), onPaste: vi.fn(), onNewSketch: vi.fn(),
    };
    await act(async () => { rerender(<DesignFilesPanel {...props} />); });
    expect(status).toHaveBeenCalledTimes(2);
    expect(card.textContent).toContain("Requires preview service");
    const button = card.querySelector(".df-card-thumb")!;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain(name);
    unmount();
    expect(start.mock.calls[0]?.[0].aborted).toBe(true);
    await act(async () => {
      finish(Response.json({ status: { preview: { state: "running", url: "http://127.0.0.1:4173/" } } }));
    });
    expect(onOpenPreviewService).not.toHaveBeenCalled();
  });

  it("keeps pages visible when the on-demand status request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));

    await renderPanel([file({ name: "page.html", kind: "html", mime: "text/html" })]);

    await waitFor(() => {
      expect(screen.getByTestId("design-file-row-page.html")).toBeTruthy();
    });
  });
});

describe("DesignFilesPanel directory navigation", () => {
  afterEach(() => {
    cleanup();
  });

  it("collapses nested files into a single folder row at root with correct descendant count", async () => {
    await renderPanel([
      file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      file({ name: "assets/icons/star.svg", kind: "image" }),
    ]);

    const dirRows = document.querySelectorAll(".df-dir-row");
    expect(dirRows.length).toBe(1);
    expect(dirRows[0]!.textContent).toContain("assets");
    expect(dirRows[0]!.textContent).toContain("2");
  });

  it("pins folders behind a Folders tab", async () => {
    await renderPanel([
      file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      file({ name: "top.html", kind: "html" }),
    ]);

    expect(tabLabels().some((text) => text.includes("Folders"))).toBe(true);
    clickTab("folders");
    expect(document.querySelectorAll(".df-dir-row").length).toBe(1);
  });

  it("clicking a folder row navigates into it and shows only basenames and nested dirs", async () => {
    // Text files keep the list-row shell, so they cover the row basename contract.
    await renderPanel([
      file({ name: "assets/notes.txt", kind: "text", mime: "text/plain" }),
      file({ name: "assets/icons/readme.txt", kind: "text", mime: "text/plain" }),
    ]);

    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);

    expect(document.querySelector(".df-breadcrumbs")).toBeTruthy();
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "assets",
    );

    // No pages at this level, so the Folders tab is the default view.
    const dirRows = document.querySelectorAll(".df-dir-row");
    expect(dirRows.length).toBe(1);
    expect(dirRows[0]!.textContent).toContain("icons");

    clickTab("cat:document");
    const fileRow = screen.getByTestId("design-file-row-assets/notes.txt");
    expect(fileRow.querySelector(".df-row-name")?.textContent).toBe("notes");
    expect(fileRow.querySelector(".df-row-name")?.textContent).not.toContain(
      "assets/",
    );
  });

  it("always renders the root breadcrumb on the default-root view", async () => {
    // Regression: managed-storage projects have currentDir==='' and no
    // rootDirName, which previously collapsed the whole breadcrumb nav to null
    // and left the toolbar blank on the left for the most common path. The root
    // crumb must always render, falling back to the t('designFiles.crumbs')
    // label when no rootDirName exists.
    await renderPanel([file({ name: "top.html", kind: "html" })]);

    expect(document.querySelector(".df-breadcrumbs")).toBeTruthy();
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "Task",
    );
  });

  it("shows rootDirName as the root breadcrumb when one is provided", async () => {
    await renderPanel([file({ name: "top.html", kind: "html" })], {
      rootDirName: "my-folder",
    });

    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "my-folder",
    );
  });

  it("clicking the root breadcrumb navigates back to root", async () => {
    await renderPanel([
      file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      file({ name: "top.html", kind: "html" }),
    ]);

    clickTab("folders");
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(document.querySelector(".df-breadcrumbs")).toBeTruthy();

    fireEvent.click(document.querySelector(".df-breadcrumb-btn")!);

    expect(
      document.querySelector(".df-breadcrumb-current")?.textContent,
    ).not.toBe("assets");
    // Back at the root, the tab choice resets to the default Pages tab.
    expect(screen.getByTestId("design-file-row-top.html")).toBeTruthy();
    clickTab("folders");
    expect(document.querySelectorAll(".df-dir-row").length).toBe(1);
  });

  it("includes subdirectory files in the flat root-level list", async () => {
    await renderPanel([
      file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      file({ name: "top.html", kind: "html" }),
    ]);

    expect(screen.getByTestId("design-file-row-top.html")).toBeTruthy();
    // The nested image is part of the root-level Images group.
    clickTab("cat:image");
    expect(screen.getByTestId("design-file-row-assets/logo.png")).toBeTruthy();
    clickTab("folders");
    expect(document.querySelectorAll(".df-dir-row").length).toBe(1);
  });

  it("preserves the current directory when remounted with navState from a previous render", async () => {
    let saved: DesignFilesNavState | undefined;

    function makePanel(nav?: DesignFilesNavState) {
      return (
        <DesignFilesPanel
          projectId="test-project"
          files={[
            file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
            file({ name: "top.html", kind: "html" }),
          ]}
          liveArtifacts={[]}
          navState={nav}
          onNavStateChange={(state) => {
            saved = state;
          }}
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
        />
      );
    }

    const { unmount } = render(makePanel());
    await flushHtmlPreviewStatus();

    fireEvent.click(screen.getByTestId("design-files-tab-folders"));
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "assets",
    );

    unmount();
    render(makePanel(saved));
    await flushHtmlPreviewStatus();

    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "assets",
    );
    expect(screen.getByTestId("design-file-row-assets/logo.png")).toBeTruthy();
  });

  it("navigates up one level via the parent breadcrumb", async () => {
    await renderPanel([file({ name: "assets/icons/star.svg", kind: "image" })]);

    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "icons",
    );

    const crumbs = Array.from(document.querySelectorAll(".df-breadcrumb-btn"));
    fireEvent.click(crumbs[crumbs.length - 1]!);
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "assets",
    );
  });

  it("clears selection when navigating into or out of a directory", async () => {
    await renderPanel([
      file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      file({ name: "top.html", kind: "html" }),
    ]);

    const topCard = screen.getByTestId("design-file-row-top.html");
    fireEvent.click(screen.getByRole("checkbox", { name: "top.html" }));
    expect(topCard.classList.contains("selected")).toBe(true);

    clickTab("folders");
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(
      screen.queryAllByRole("checkbox", { checked: true }).length,
    ).toBe(0);

    fireEvent.click(document.querySelector(".df-breadcrumb-btn")!);
    expect(
      screen.queryAllByRole("checkbox", { checked: true }).length,
    ).toBe(0);
  });

  it("resets currentDir automatically when all files in the current subdirectory are removed", async () => {
    function makePanel(files: ProjectFile[]) {
      return (
        <DesignFilesPanel
          projectId="test-project"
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
        />
      );
    }

    const { rerender } = render(
      makePanel([
        file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
        file({ name: "top.html", kind: "html" }),
      ]),
    );
    await flushHtmlPreviewStatus();

    fireEvent.click(screen.getByTestId("design-files-tab-folders"));
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe(
      "assets",
    );

    rerender(makePanel([file({ name: "top.html", kind: "html" })]));
    await flushHtmlPreviewStatus();

    expect(
      document.querySelector(".df-breadcrumb-current")?.textContent,
    ).not.toBe("assets");
    expect(screen.getByTestId("design-file-row-top.html")).toBeTruthy();
  });
});

describe("DesignFilesPanel current-directory sync", () => {
  afterEach(() => cleanup());

  it("reports the active folder so new files are created under it, not the root", async () => {
    const onCurrentDirChange = vi.fn();
    await renderPanel(
      [
        file({ name: "top.html", kind: "html" }),
        file({ name: "assets/logo.png", kind: "image", mime: "image/png" }),
      ],
      { onCurrentDirChange },
    );
    // Mounts at the root.
    expect(onCurrentDirChange).toHaveBeenLastCalledWith("");
    // Navigate into the folder — the parent must learn the new target dir, or
    // upload / paste / new-sketch would create at the project root (#3358 regression).
    clickTab("folders");
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    expect(onCurrentDirChange).toHaveBeenLastCalledWith("assets");
  });
});

describe("DesignFilesPanel persisted (empty) folders", () => {
  afterEach(() => cleanup());

  it("shows an empty persisted folder that has no files under it", async () => {
    // Only a root file + an empty persisted folder; the folder must still
    // appear (it would vanish if we derived dirs from file paths alone).
    await renderPanel([file({ name: "top.html", kind: "html" })], {
      folders: [folder("assets")],
    });
    clickTab("folders");
    const dirRows = [...document.querySelectorAll(".df-dir-row")];
    expect(dirRows.some((r) => r.textContent?.includes("assets"))).toBe(true);
  });

  it("surfaces a nested empty persisted folder after navigating into its parent", async () => {
    await renderPanel([], { folders: [folder("assets"), folder("assets/icons")] });
    // Zero files, but the persisted folder still renders the tree (not the
    // empty state), so 'assets' is navigable at the root.
    const rootDirs = [
      ...document.querySelectorAll(".df-dir-row .df-row-name"),
    ].map((e) => e.textContent);
    expect(rootDirs).toContain("assets");
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    const nestedDirs = [
      ...document.querySelectorAll(".df-dir-row .df-row-name"),
    ].map((e) => e.textContent);
    expect(nestedDirs).toContain("icons");
  });
});

// A non-owner member's local mirror trailing the published head
// (`downloadPending`, see useProjectCollab) can still have a complete older
// materialization. Keep that useful content visible while the project-level
// sync badge communicates that a newer version is arriving. Only the
// no-local-content case should replace the empty state with a loading surface.
describe("DesignFilesPanel pending sync (downloadPending)", () => {
  afterEach(() => cleanup());

  it("keeps an existing non-html file visible and openable while a newer version downloads", async () => {
    const { onOpenFile } = await renderPanel(
      [file({ name: "notes.txt", kind: "text", mime: "text/plain" })],
      { downloadPending: true },
    );

    const row = screen.getByTestId("design-file-row-notes.txt");
    expect(row.className).not.toContain("df-row-pending");
    expect(row.querySelector(".df-row-name")?.textContent).toBe("notes");
    expect(row.querySelector(".skeleton-block")).toBeNull();

    fireEvent.click(row.querySelector(".df-row-name-btn")!);
    expect(onOpenFile).toHaveBeenCalledWith("notes.txt");
  });

  it("keeps an existing HTML page card visible and openable while a newer version downloads", async () => {
    const { onOpenFile } = await renderPanel(
      [file({ name: "page.html", kind: "html", mime: "text/html" })],
      { downloadPending: true },
    );

    const card = screen.getByTestId("design-file-row-page.html");
    expect(card.className).not.toContain("df-card-pending");
    expect(card.querySelector(".df-card-name")?.textContent).toBe("page");
    const openButton = card.querySelector<HTMLButtonElement>(".df-card-thumb");
    expect(openButton).toBeTruthy();
    fireEvent.click(openButton!);
    expect(onOpenFile).toHaveBeenCalledWith("page.html");
  });

  it("keeps an existing image card visible and openable while a newer version downloads", async () => {
    const { onOpenFile } = await renderPanel(
      [file({ name: "photo.png", kind: "image", mime: "image/png" })],
      { downloadPending: true },
    );

    const card = screen.getByTestId("design-file-row-photo.png");
    expect(card.className).not.toContain("df-card-pending");
    expect(card.className).toContain("df-card--image");
    const openButton = card.querySelector<HTMLButtonElement>(".df-card-thumb");
    expect(openButton).toBeTruthy();
    fireEvent.click(openButton!);
    expect(onOpenFile).toHaveBeenCalledWith("photo.png");
  });

  it("still reports the correct per-category file counts in the tab bar while pending", async () => {
    await renderPanel(
      [
        file({ name: "a.txt", kind: "text", mime: "text/plain" }),
        file({ name: "b.txt", kind: "text", mime: "text/plain" }),
      ],
      { downloadPending: true },
    );
    expect(tabLabels().join(" ")).toContain("2");
  });

  it("uses the syncing empty state only when no local content is available", async () => {
    await renderPanel([], { downloadPending: true, viewerOnly: true });

    expect(screen.getByTestId("design-files-syncing")).toBeTruthy();
    expect(screen.queryByTestId("design-files-empty")).toBeNull();
  });

  it("replaces the retained materialization directly when the pull completes", async () => {
    const commonProps = {
      projectId: "test-project",
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      onOpenFile: vi.fn(),
      onOpenLiveArtifact: vi.fn(),
      onRenameFile: vi.fn(),
      onDeleteFile: vi.fn(),
      onDeleteFiles: vi.fn(),
      onUpload: vi.fn(),
      onUploadFiles: vi.fn(),
      onPaste: vi.fn(),
      onNewSketch: vi.fn(),
      viewerOnly: true,
    };
    const { rerender } = render(
      <DesignFilesPanel
        {...commonProps}
        files={[file({ name: "version-one.txt", kind: "text", mime: "text/plain" })]}
        downloadPending
      />,
    );
    expect(screen.getByText("version-one")).toBeTruthy();
    expect(document.querySelector(".skeleton-block")).toBeNull();

    rerender(
      <DesignFilesPanel
        {...commonProps}
        files={[file({ name: "version-two.txt", kind: "text", mime: "text/plain" })]}
        downloadPending={false}
      />,
    );
    expect(screen.queryByText("version-one.txt")).toBeNull();
    expect(screen.getByText("version-two")).toBeTruthy();
    expect(document.querySelector(".skeleton-block")).toBeNull();
  });
});

// Artifact-output directories (preview-dist, dist, build, out, output,
// .output) hold deliverables, so the session view shows their HTML pages only:
// every other file under them stays hidden, and a directory without any HTML
// beneath it disappears entirely.
describe("DesignFilesPanel artifact output directories", () => {
  afterEach(() => cleanup());

  const dirNames = () =>
    [...document.querySelectorAll(".df-dir-row .df-row-name")].map(
      (el) => el.textContent,
    );

  function openFolder(name: string) {
    const row = [...document.querySelectorAll(".df-dir-row")].find(
      (candidate) =>
        candidate.querySelector(".df-row-name")?.textContent === name,
    );
    fireEvent.click(row!.querySelector(".df-row-name-btn")!);
  }

  it("lists only HTML under output directories and hides directories without HTML", async () => {
    await renderPanel([
      file({ name: "preview-dist/index.html" }),
      file({ name: "preview-dist/pages/about.html" }),
      file({
        name: "preview-dist/assets/app.js",
        kind: "code",
        mime: "text/javascript",
      }),
      file({
        name: "preview-dist/assets/img/logo.png",
        kind: "image",
        mime: "image/png",
      }),
      file({
        name: "dist/vendor/app.js",
        kind: "code",
        mime: "text/javascript",
      }),
      file({ name: "source/logo.png", kind: "image", mime: "image/png" }),
    ]);

    // `dist` holds no HTML at all, so the directory itself is gone; `source`
    // is not an output directory and keeps its regular content.
    clickTab("folders");
    expect(dirNames()).toEqual(["preview-dist", "source"]);

    openFolder("preview-dist");
    clickTab("folders");
    expect(dirNames()).toEqual(["pages"]);

    // Build resources under an output directory never reach any list.
    expect(
      screen.queryByTestId("design-file-row-preview-dist/assets/app.js"),
    ).toBeNull();
    expect(
      screen.queryByTestId("design-file-row-preview-dist/assets/img/logo.png"),
    ).toBeNull();
    expect(
      screen.queryByTestId("design-file-row-dist/vendor/app.js"),
    ).toBeNull();
  });

  it("hides persisted output folders that hold no HTML page", async () => {
    await renderPanel([file({ name: "preview-dist/index.html" })], {
      folders: [
        folder("dist"),
        folder("dist/assets"),
        folder("preview-dist"),
        folder("source"),
      ],
    });

    clickTab("folders");
    expect(dirNames()).toEqual(["preview-dist", "source"]);
  });

  it("shows the empty state when every task file is a hidden output resource", async () => {
    await renderPanel(
      [
        file({
          name: "dist/vendor/app.js",
          kind: "code",
          mime: "text/javascript",
        }),
        file({
          name: "preview-dist/assets/logo.png",
          kind: "image",
          mime: "image/png",
        }),
      ],
      { folders: [folder("dist"), folder("preview-dist")] },
    );

    expect(screen.getByTestId("design-files-empty")).toBeTruthy();
    expect(tabLabels()).toEqual([]);
  });

  it("keeps HTML pages in nested output directories and hides their resource folders", async () => {
    await renderPanel([
      file({ name: "app/dist/index.html" }),
      file({
        name: "app/dist/assets/app.js",
        kind: "code",
        mime: "text/javascript",
      }),
      file({ name: ".output/report.html" }),
      file({
        name: ".output/assets/app.js",
        kind: "code",
        mime: "text/javascript",
      }),
    ]);

    expect(
      screen.getByTestId("design-file-row-app/dist/index.html"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("design-file-row-.output/report.html"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("design-file-row-app/dist/assets/app.js"),
    ).toBeNull();
    expect(
      screen.queryByTestId("design-file-row-.output/assets/app.js"),
    ).toBeNull();

    clickTab("folders");
    expect(dirNames()).toEqual([".output", "app"]);

    openFolder("app");
    clickTab("folders");
    expect(dirNames()).toEqual(["dist"]);
  });

  it("shows src and source HTML pages while keeping compiled output pages with those directory names", async () => {
    await renderPanel([
      file({ name: "src/index.html" }),
      file({ name: "source/index.html" }),
      file({ name: "pages/src/detail.html" }),
      file({ name: "dist/src/index.html" }),
      file({ name: "preview-dist/source/detail.html" }),
    ]);

    expect(screen.getByTestId("design-file-row-src/index.html")).toBeTruthy();
    expect(screen.getByTestId("design-file-row-source/index.html")).toBeTruthy();
    expect(
      screen.getByTestId("design-file-row-pages/src/detail.html"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("design-file-row-dist/src/index.html"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("design-file-row-preview-dist/source/detail.html"),
    ).toBeTruthy();
  });
});

describe("DesignFilesPanel Git runner pages", () => {
  afterEach(() => cleanup());

  const runnerPages = [
    {
      relativePath: "docs/home.html",
      name: "home.html",
      size: 2 * 1024 * 1024,
      mtime: 1700000000000,
    },
    {
      relativePath: "docs/about.html",
      name: "about.html",
      size: 2 * 1024 * 1024,
      mtime: 1700000000001,
    },
  ];

  // The workspace merges task and runner entries before handing them to the
  // panel; these tests exercise that merged list through the real panel.
  function mergedFiles(
    taskFiles: ProjectFile[],
    caseInsensitivePaths = false,
  ): ProjectFile[] {
    return mergeGitContextFiles(taskFiles, runnerPages, { caseInsensitivePaths });
  }

  function stubThumbnailFetch() {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("shows runner pages in the existing directory navigation with a Git badge", async () => {
    const fetchMock = stubThumbnailFetch();
    const { container } = await renderPanel(mergedFiles([]));

    await waitFor(() => {
      expect(container.querySelectorAll('[data-source="git"]')).toHaveLength(2);
    });
    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-source="git"]'));
    expect(cards.every(card => card.querySelector("span[title] svg"))).toBe(true);

    clickTab("folders");
    fireEvent.click(document.querySelector(".df-dir-row .df-row-name-btn")!);
    clickTab("cat:html");

    expect(document.querySelector(".df-breadcrumb-current")?.textContent).toBe("docs");
    expect(
      Array.from(container.querySelectorAll('[data-source="git"] .df-card-name'))
        .map(element => element.textContent),
    ).toEqual(["about", "home"]);

    const iframe = container.querySelector<HTMLIFrameElement>(
      '[data-source="git"] .df-card-thumb iframe',
    );
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute("src")).toContain(
      "/api/projects/test-project/git-context/raw/docs/about.html?",
    );
    expect(iframe?.getAttribute("src")).toContain("odPreviewBridge=base");
    expect(
      fetchMock.mock.calls.some(call => String(call[0]).includes("/git-context/raw/")),
    ).toBe(false);
  });

  it("shows an unavailable cover for a static-failing Git-context page", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/git-context/html-preview-status")) {
        return new Response(JSON.stringify({ status: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({
        status: {
          "docs/about.html": true,
          "docs/home.html": false,
        },
      }), { status: 200 });
    }));
    const { container } = await renderPanel(mergedFiles([]));

    await waitFor(() => {
      expect(screen.getByTestId("design-file-row-docs/about.html")).toBeTruthy();
    });
    const failingCard = screen.getByTestId("design-file-row-docs/home.html");
    const failingThumb = failingCard.querySelector(".df-card-thumb");
    expect(failingThumb?.classList.contains("df-card-thumb--unavailable")).toBe(true);
    expect(failingThumb?.querySelector(".df-html-unavailable-icon")).toBeTruthy();
    expect(failingThumb?.querySelector("iframe")).toBeNull();
    expect(
      container.querySelector('[data-source="git"] .df-card-thumb iframe'),
    ).toBeTruthy();
  });

  it("keeps a task page at the same path and drops its runner twin", async () => {
    stubThumbnailFetch();
    const { container } = await renderPanel(
      mergedFiles([
        file({
          name: "docs/home.html",
          size: 2 * 1024 * 1024,
          mtime: 1700000000002,
        }),
      ]),
    );

    await waitFor(() => {
      expect(screen.getByTestId("design-file-row-docs/about.html")).toBeTruthy();
    });
    const shadowed = screen.getAllByTestId("design-file-row-docs/home.html");
    expect(shadowed).toHaveLength(1);
    expect(shadowed[0]!.getAttribute("data-source")).toBeNull();
    expect(
      screen.getByTestId("design-file-row-docs/about.html").getAttribute("data-source"),
    ).toBe("git");
    expect(container.querySelectorAll('[data-source="git"]')).toHaveLength(1);
  });

  it("keeps case variants apart when daemon paths are case-sensitive", async () => {
    stubThumbnailFetch();
    const { container } = await renderPanel(mergedFiles([file({ name: "Docs/HOME.html" })]));

    await waitFor(() => {
      expect(screen.getByTestId("design-file-row-docs/about.html")).toBeTruthy();
    });
    expect(screen.getByTestId("design-file-row-Docs/HOME.html")).toBeTruthy();
    expect(screen.getByTestId("design-file-row-docs/home.html")).toBeTruthy();
    expect(container.querySelectorAll('[data-source="git"]')).toHaveLength(2);
  });

  it("lets a task page shadow a case variant when daemon paths ignore case", async () => {
    stubThumbnailFetch();
    const { container } = await renderPanel(
      mergedFiles([file({ name: "Docs/HOME.html" })], true),
    );

    await waitFor(() => {
      expect(screen.getByTestId("design-file-row-docs/about.html")).toBeTruthy();
    });
    expect(screen.getByTestId("design-file-row-Docs/HOME.html")).toBeTruthy();
    expect(screen.queryByTestId("design-file-row-docs/home.html")).toBeNull();
    expect(container.querySelectorAll('[data-source="git"]')).toHaveLength(1);
  });

  it("opens a runner page through the ordinary file viewer", async () => {
    stubThumbnailFetch();
    const { container, onOpenFile } = await renderPanel(mergedFiles([]));

    await waitFor(() => {
      expect(container.querySelector('[data-source="git"]')).toBeTruthy();
    });
    fireEvent.click(container.querySelector('[data-source="git"] .df-card-thumb')!);

    expect(onOpenFile).toHaveBeenCalledWith("docs/about.html");
  });
});
