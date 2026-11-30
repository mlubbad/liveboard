// Pure Paper-style layout engine (see reference/Paper Layout and Grouping.md).
// Every artboard gap is an exact 80 px world unit; sections stack vertically with a
// clear 160 px gap and wrap rows at `columns` (default 4), clearing the tallest artboard
// in the preceding row by 80 px.
import type { BoardSnapshot, Camera, Page, Point, Rect, Screen, Section, Size } from "./types.ts";

/** Paper's exact spacing between adjacent artboards (horizontal and vertical). */
export const ARTBOARD_GAP = 80;
/** Generous horizontal breathing room on Storyboards for directional transition arrows + legible labels. */
export const STORYBOARD_GAP = 260;
/** Space between distinct sections/groups on the canvas. */
export const SECTION_GAP = 180;
/** Section heading height and gap above its first row of artboards. */
export const SECTION_HEADER_HEIGHT = 44;
export const SECTION_HEADER_GAP = 72;
/** Outer canvas breathing room around the whole board. */
export const BOARD_MARGIN = 140;
/** Default artboards per row in a section before wrapping. */
export const DEFAULT_SECTION_COLUMNS = 4;

export const ZOOM_MIN = 0.08;
export const ZOOM_MAX = 3;

export interface SectionLayout {
  readonly section: Section;
  readonly headerRect: Rect;
  readonly bounds: Rect;
  readonly screens: readonly ScreenLayout[];
}

export interface ScreenLayout {
  readonly screen: Screen;
  readonly rect: Rect;
}

export interface BoardLayout {
  readonly isStoryboard: boolean;
  readonly sections: readonly SectionLayout[];
  readonly byScreenId: ReadonlyMap<string, ScreenLayout>;
  readonly bounds: Rect;
}

export const DEFAULT_PAGE_ID = "__default__" as const;

export function isDividerPage(page: Page): boolean {
  return page.kind === "divider";
}

export function isStoryboardPage(page: Page): boolean {
  return page.kind === "storyboard";
}

/** Ordered active Pages (and dividers) in a board; synthesizes one default page for legacy single-canvas boards. */
export function resolveBoardPages(snapshot: BoardSnapshot): readonly Page[] {
  const active = (snapshot.pages ?? []).filter((p) => p.deletedAt === null);
  const canvasPages = active.filter((p) => p.kind !== "divider");
  if (canvasPages.length === 0) {
    return [
      {
        id: DEFAULT_PAGE_ID,
        boardId: snapshot.board.id,
        kind: "page",
        title: snapshot.board.name,
        description: snapshot.board.description,
        sectionOrder: snapshot.board.sectionOrder,
        createdAt: snapshot.board.createdAt,
        updatedAt: snapshot.board.updatedAt,
        deletedAt: null,
      },
    ];
  }
  const byId = new Map(active.map((p) => [p.id, p]));
  const result: Page[] = [];
  for (const id of snapshot.board.pageOrder ?? []) {
    const found = byId.get(id);
    if (found) {
      result.push(found);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) result.push(remaining);
  return result;
}

export function orderedSectionsForPage(
  snapshot: BoardSnapshot,
  pageId: string | null = null,
): Section[] {
  const active = snapshot.sections.filter((s) => s.deletedAt === null);
  const pages = resolveBoardPages(snapshot);
  const canvasPages = pages.filter((p) => p.kind !== "divider");
  const hasRealPages = (snapshot.pages ?? []).some((p) => p.deletedAt === null && p.kind !== "divider");

  let filtered: Section[];
  let orderList: readonly string[];

  if (!hasRealPages || pageId === null || pageId === DEFAULT_PAGE_ID) {
    filtered = active;
    orderList = snapshot.board.sectionOrder;
  } else {
    const firstRealPageId = canvasPages[0]?.id ?? null;
    const targetPage = canvasPages.find((p) => p.id === pageId) ?? null;
    filtered = active.filter((s) =>
      s.pageId === pageId || (s.pageId === null && pageId === firstRealPageId),
    );
    orderList = targetPage?.sectionOrder.length
      ? [...targetPage.sectionOrder, ...snapshot.board.sectionOrder]
      : snapshot.board.sectionOrder;
  }

  const byId = new Map(filtered.map((s) => [s.id, s]));
  const result: Section[] = [];
  for (const id of orderList) {
    const found = byId.get(id);
    if (found) {
      result.push(found);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) result.push(remaining);
  return result;
}

function orderedScreensForSection(section: Section, screens: readonly Screen[]): Screen[] {
  const active = screens.filter((s) => s.deletedAt === null && s.sectionId === section.id);
  const byId = new Map(active.map((s) => [s.id, s]));
  const result: Screen[] = [];
  for (const id of section.screenOrder) {
    const found = byId.get(id);
    if (found) {
      result.push(found);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) result.push(remaining);
  return result;
}

export function layoutBoard(snapshot: BoardSnapshot, pageId?: string | null): BoardLayout {
  const pages = resolveBoardPages(snapshot);
  const targetPage =
    pageId && pageId !== DEFAULT_PAGE_ID
      ? pages.find((p) => p.id === pageId) ?? null
      : pages.find((p) => !isDividerPage(p)) ?? null;
  const isStoryboard = Boolean(targetPage && isStoryboardPage(targetPage));
  const horizGap = isStoryboard ? STORYBOARD_GAP : ARTBOARD_GAP;

  const sections = orderedSectionsForPage(snapshot, pageId ?? null);
  const sectionLayouts: SectionLayout[] = [];
  const byScreenId = new Map<string, ScreenLayout>();

  let cursorY = BOARD_MARGIN;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includeRect = (rect: Rect) => {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  };

  for (const section of sections) {
    const screens = orderedScreensForSection(section, snapshot.screens);
    // Storyboards flow left-to-right in one clean journey strip unless columns is explicitly capped.
    const cols = Math.max(
      1,
      section.columns ?? (isStoryboard ? Math.max(screens.length, 1) : DEFAULT_SECTION_COLUMNS),
    );
    const maxBeatHeight = isStoryboard
      ? screens.reduce((m, s) => Math.max(m, s.image.height), 0)
      : 0;

    const headerX = BOARD_MARGIN;
    const headerY = cursorY;
    const screenStartY = headerY + SECTION_HEADER_HEIGHT + SECTION_HEADER_GAP;

    let rowY = screenStartY;
    let rowX = BOARD_MARGIN;
    let rowTallest = 0;
    let colIndex = 0;

    let secMinX = headerX;
    let secMinY = headerY;
    let secMaxX = headerX + 480;
    let secMaxY = headerY + SECTION_HEADER_HEIGHT;

    const placedScreens: ScreenLayout[] = [];

    for (const screen of screens) {
      const w = screen.image.width;
      const h = screen.image.height;

      let rect: Rect;
      if (screen.position !== null) {
        rect = { x: screen.position.x, y: screen.position.y, width: w, height: h };
      } else {
        if (colIndex >= cols) {
          rowY += rowTallest + ARTBOARD_GAP;
          rowX = BOARD_MARGIN;
          rowTallest = 0;
          colIndex = 0;
        }
        // Vertically center shorter system-beat cards on Storyboards so transition arrows run straight!
        const verticalOffset =
          isStoryboard && maxBeatHeight > h ? Math.round((maxBeatHeight - h) / 2) : 0;
        rect = { x: rowX, y: rowY + verticalOffset, width: w, height: h };
        rowX += w + horizGap;
        rowTallest = Math.max(rowTallest, h + verticalOffset);
        colIndex += 1;
      }

      const placed: ScreenLayout = { screen, rect };
      placedScreens.push(placed);
      byScreenId.set(screen.id, placed);

      secMinX = Math.min(secMinX, rect.x);
      secMinY = Math.min(secMinY, rect.y);
      secMaxX = Math.max(secMaxX, rect.x + rect.width);
      secMaxY = Math.max(secMaxY, rect.y + rect.height);
      includeRect(rect);
    }

    const headerRect: Rect = {
      x: headerX,
      y: headerY,
      width: Math.max(480, secMaxX - headerX),
      height: SECTION_HEADER_HEIGHT,
    };
    includeRect(headerRect);

    const sectionBounds: Rect = {
      x: secMinX,
      y: secMinY,
      width: secMaxX - secMinX,
      height: secMaxY - secMinY,
    };

    sectionLayouts.push({
      section,
      headerRect,
      bounds: sectionBounds,
      screens: placedScreens,
    });

    const bottomOfAutoFlow =
      screens.some((s) => s.position === null)
        ? rowY + rowTallest
        : Math.max(secMaxY, headerY + SECTION_HEADER_HEIGHT);
    cursorY = Math.max(bottomOfAutoFlow, secMaxY) + SECTION_GAP;
  }

  const bounds: Rect =
    minX === Infinity
      ? { x: 0, y: 0, width: 1200, height: 800 }
      : {
          x: minX - BOARD_MARGIN,
          y: minY - BOARD_MARGIN,
          width: maxX - minX + BOARD_MARGIN * 2,
          height: maxY - minY + BOARD_MARGIN * 2,
        };

  return { isStoryboard, sections: sectionLayouts, byScreenId, bounds };
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Camera that fits `target` comfortably inside `viewport` with padding. */
export function fitCamera(target: Rect, viewport: Size, padding = 48): Camera {
  const usableW = Math.max(100, viewport.width - padding * 2);
  const usableH = Math.max(100, viewport.height - padding * 2);
  const rawZoom = Math.min(usableW / Math.max(1, target.width), usableH / Math.max(1, target.height));
  const zoom = clampZoom(Math.min(1, rawZoom));
  const contentW = target.width * zoom;
  const contentH = target.height * zoom;
  return {
    zoom,
    x: Math.round((viewport.width - contentW) / 2 - target.x * zoom),
    y: Math.round((viewport.height - contentH) / 2 - target.y * zoom),
  };
}

/** Camera that centers a single screen nicely inside a focus viewport. */
export function focusCamera(screenSize: Size, viewport: Size, padding = 40): Camera {
  const usableW = Math.max(100, viewport.width - padding * 2);
  const usableH = Math.max(100, viewport.height - padding * 2);
  const rawZoom = Math.min(
    usableW / Math.max(1, screenSize.width),
    usableH / Math.max(1, screenSize.height),
  );
  const zoom = clampZoom(Math.min(1, rawZoom));
  return {
    zoom,
    x: Math.round((viewport.width - screenSize.width * zoom) / 2),
    y: Math.round((viewport.height - screenSize.height * zoom) / 2),
  };
}

/** Zoom around a viewport-relative anchor point (keeps the point under the cursor fixed). */
export function zoomAroundPoint(camera: Camera, nextZoom: number, anchor: Point): Camera {
  const zoom = clampZoom(nextZoom);
  const worldX = (anchor.x - camera.x) / camera.zoom;
  const worldY = (anchor.y - camera.y) / camera.zoom;
  return {
    zoom,
    x: anchor.x - worldX * zoom,
    y: anchor.y - worldY * zoom,
  };
}
