// Single-writer append-only JSONL store + content-addressed PNG asset store.
// Follows Plannotator Inbox's `packages/shared/inbox/store.ts` pattern:
// - Every mutation appends ONE JSON line with a monotonic `seq` cursor and a full record snapshot.
// - In-memory projection updates synchronously from that line and notifies subscribers in seq order.
// - Binary images live under `<dataDir>/assets/<sha256>.png` and are deduplicated by hash.
// Uses only standard `node:*` APIs so it runs natively on both Node 22+ and Bun.

import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  LIVEBOARD_SCHEMA_VERSION,
  resolveFrontStateId,
  type AnnotationReply,
  type Board,
  type BoardSnapshot,
  type BoardSummary,
  type CaptureSpec,
  type LiveboardEvent,
  type LogRecord,
  type LogRecordPayload,
  type MarkupElement,
  type Page,
  type PageKind,
  type Point,
  type Screen,
  type ScreenAnnotation,
  type ScreenHtml,
  type ScreenImage,
  type ScreenProposal,
  type ScreenStateKind,
  type ScreenStateVariant,
  type Section,
  type StoryboardBeatMeta,
  type ThemeMode,
} from "./types.ts";

export function makeId(prefix: string): string {
  const ts = Date.now().toString(36).padStart(9, "0");
  const rand = randomBytes(6).toString("hex");
  return `${prefix}_${ts}${rand}`;
}

/** Read natural width and height directly from a PNG IHDR chunk (zero dependencies). */
export function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47 ||
    buffer[4] !== 0x0d ||
    buffer[5] !== 0x0a ||
    buffer[6] !== 0x1a ||
    buffer[7] !== 0x0a
  ) {
    return null;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

export interface CreateBoardInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly projectPath?: string | null;
  readonly threadIds?: readonly string[];
}

export interface CreatePageInput {
  readonly id?: string;
  readonly boardId: string;
  readonly kind?: PageKind;
  readonly title: string;
  readonly description?: string | null;
  readonly requestPrompt?: string | null;
  readonly requestStatus?: "pending" | "ready" | null;
}

export interface CreateSectionInput {
  readonly id?: string;
  readonly boardId: string;
  readonly pageId?: string | null;
  readonly pageTitle?: string | null;
  readonly title: string;
  readonly description?: string | null;
  readonly columns?: number | null;
}

export interface UpsertScreenInput {
  readonly id?: string;
  readonly boardId: string;
  readonly sectionId: string;
  readonly title: string;
  readonly url?: string | null;
  readonly route?: string | null;
  readonly stateLabel?: string | null;
  readonly persona?: string | null;
  readonly theme?: ThemeMode | null;
  readonly commit?: string | null;
  readonly note?: string | null;
  readonly beat?: StoryboardBeatMeta | null;
  readonly proposal?: ScreenProposal | null;
  readonly position?: Point | null;
  readonly image: ScreenImage;
  readonly html?: ScreenHtml | null;
  readonly states?: readonly ScreenStateVariant[];
  readonly captureSpec?: CaptureSpec | null;
  readonly capturedAt?: string;
}

export type StoreListener = (event: LiveboardEvent) => void;

export class LiveboardStore {
  readonly dataDir: string;
  readonly logPath: string;
  readonly assetsDir: string;

  private seq = 0;
  private readonly log: LogRecord[] = [];
  private readonly boards = new Map<string, Board>();
  private readonly pages = new Map<string, Page>();
  private readonly sections = new Map<string, Section>();
  private readonly screens = new Map<string, Screen>();
  private readonly annotations = new Map<string, ScreenAnnotation>();
  private readonly listeners = new Set<StoreListener>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.logPath = join(dataDir, "liveboard.jsonl");
    this.assetsDir = join(dataDir, "assets");
    mkdirSync(this.assetsDir, { recursive: true });
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!existsSync(this.logPath)) return;
    const raw = readFileSync(this.logPath, "utf8");
    const lines = raw.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: LogRecord;
      try {
        parsed = JSON.parse(trimmed) as LogRecord;
      } catch {
        // Ignore a partial trailing line after an unclean process kill.
        continue;
      }
      if (parsed.v !== LIVEBOARD_SCHEMA_VERSION || typeof parsed.seq !== "number") continue;
      this.applyRecord(parsed);
      this.log.push(parsed);
      if (parsed.seq > this.seq) this.seq = parsed.seq;
    }
  }

  private applyRecord(entry: LogRecord): void {
    const { payload } = entry;
    switch (payload.kind) {
      case "board": {
        const rec = payload.record;
        this.boards.set(rec.id, {
          ...rec,
          pageOrder: Array.isArray(rec.pageOrder) ? rec.pageOrder : [],
        });
        break;
      }
      case "page":
        this.pages.set(payload.record.id, payload.record);
        break;
      case "section": {
        const rec = payload.record;
        this.sections.set(rec.id, {
          ...rec,
          pageId: rec.pageId ?? null,
        });
        break;
      }
      case "screen":
        this.screens.set(payload.record.id, payload.record);
        break;
      case "annotation":
        this.annotations.set(payload.record.id, payload.record);
        break;
    }
  }

  private append(payload: LogRecordPayload): LogRecord {
    const entry: LogRecord = {
      v: LIVEBOARD_SCHEMA_VERSION,
      seq: this.seq + 1,
      at: new Date().toISOString(),
      payload,
    };
    appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`, "utf8");
    this.seq = entry.seq;
    this.log.push(entry);
    this.applyRecord(entry);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // One misbehaving subscriber never breaks persistence or other subscribers.
      }
    }
    return entry;
  }

  currentSeq(): number {
    return this.seq;
  }

  eventsSince(afterSeq: number): readonly LogRecord[] {
    if (afterSeq <= 0) return [...this.log];
    return this.log.filter((entry) => entry.seq > afterSeq);
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // -------------------------------------------------------------------------
  // Content-addressed asset store

  putAsset(buffer: Buffer, extension: "png" | "webp" | "jpg" = "png"): string {
    const hash = createHash("sha256").update(buffer).digest("hex");
    const target = this.assetPath(hash, extension);
    if (!existsSync(target)) {
      writeFileSync(target, buffer);
    }
    return hash;
  }

  putHtmlAsset(html: string): string {
    const buf = Buffer.from(html, "utf8");
    const hash = createHash("sha256").update(buf).digest("hex");
    const target = join(this.assetsDir, `${hash}.html`);
    if (!existsSync(target)) {
      writeFileSync(target, buf);
    }
    return hash;
  }

  readHtmlAsset(hash: string): string | null {
    if (!/^[a-f0-9]{64}$/u.test(hash)) return null;
    const path = join(this.assetsDir, `${hash}.html`);
    if (!existsSync(path)) return null;
    return readFileSync(path, "utf8");
  }

  assetPath(hash: string, extension: "png" | "webp" | "jpg" = "png"): string {
    if (!/^[a-f0-9]{64}$/u.test(hash)) {
      throw new Error(`Invalid asset hash: ${hash}`);
    }
    return join(this.assetsDir, `${hash}.${extension}`);
  }

  readAsset(hash: string): { buffer: Buffer; contentType: string } | null {
    if (!/^[a-f0-9]{64}$/u.test(hash)) return null;
    for (const [ext, contentType] of [
      ["png", "image/png"],
      ["webp", "image/webp"],
      ["jpg", "image/jpeg"],
    ] as const) {
      const path = join(this.assetsDir, `${hash}.${ext}`);
      if (existsSync(path)) {
        return { buffer: readFileSync(path), contentType };
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Boards

  listBoards(options?: { readonly archivedOnly?: boolean }): BoardSummary[] {
    const wantArchived = options?.archivedOnly === true;
    const results: BoardSummary[] = [];
    for (const board of this.boards.values()) {
      const isArchived = board.archivedAt !== null;
      if (wantArchived ? !isArchived : isArchived) continue;
      let pageCount = 0;
      let storyboardCount = 0;
      let latestAt = board.updatedAt;
      for (const p of this.pages.values()) {
        if (p.boardId !== board.id || p.deletedAt !== null || p.kind === "divider") continue;
        pageCount += 1;
        if (p.kind === "storyboard") storyboardCount += 1;
        if (p.updatedAt > latestAt) latestAt = p.updatedAt;
      }
      let sectionCount = 0;
      for (const s of this.sections.values()) {
        if (s.boardId === board.id && s.deletedAt === null) {
          sectionCount += 1;
          if (s.updatedAt > latestAt) latestAt = s.updatedAt;
        }
      }
      const boardScreens: Screen[] = [];
      let proposalCount = 0;
      for (const sc of this.screens.values()) {
        if (sc.boardId !== board.id || sc.deletedAt !== null) continue;
        boardScreens.push(sc);
        if (sc.capturedAt > latestAt) latestAt = sc.capturedAt;
        const hasProposed =
          Boolean(sc.proposal) || Boolean(sc.states?.some((st) => st.kind === "proposed"));
        if (hasProposed) proposalCount += 1;
      }
      boardScreens.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
      const previewHashes: string[] = [];
      for (const sc of boardScreens) {
        if (previewHashes.length >= 3) break;
        const frontId = resolveFrontStateId(sc);
        const frontState = frontId ? sc.states?.find((st) => st.id === frontId) : null;
        const hash = frontState?.image?.hash || sc.image.hash;
        if (hash && !previewHashes.includes(hash)) {
          previewHashes.push(hash);
        }
      }
      let openAnnotationCount = 0;
      for (const a of this.annotations.values()) {
        if (a.boardId === board.id && a.deletedAt === null) {
          if (a.updatedAt > latestAt) latestAt = a.updatedAt;
          if (a.status === "open") openAnnotationCount += 1;
        }
      }
      results.push({
        id: board.id,
        name: board.name,
        description: board.description,
        projectPath: board.projectPath,
        threadIds: board.threadIds,
        pageCount: Math.max(pageCount, sectionCount > 0 ? 1 : 0),
        storyboardCount,
        sectionCount,
        screenCount: boardScreens.length,
        proposalCount,
        openAnnotationCount,
        previewHashes,
        updatedAt: latestAt,
        archivedAt: board.archivedAt,
      });
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getBoardSnapshot(boardId: string): BoardSnapshot | null {
    const board = this.boards.get(boardId);
    if (!board || board.archivedAt !== null) return null;
    const pages = [...this.pages.values()].filter(
      (p) => p.boardId === boardId && p.deletedAt === null,
    );
    const sections = [...this.sections.values()].filter(
      (s) => s.boardId === boardId && s.deletedAt === null,
    );
    const screens = [...this.screens.values()].filter(
      (s) => s.boardId === boardId && s.deletedAt === null,
    );
    const deletedScreens = [...this.screens.values()]
      .filter((s) => s.boardId === boardId && s.deletedAt !== null)
      .sort((a, b) => (b.deletedAt ?? "").localeCompare(a.deletedAt ?? ""));
    const annotations = [...this.annotations.values()].filter(
      (a) => a.boardId === boardId && a.deletedAt === null,
    );
    return { seq: this.seq, board, pages, sections, screens, deletedScreens, annotations };
  }

  createBoard(input: CreateBoardInput): Board {
    const now = new Date().toISOString();
    const id = input.id?.trim() || makeId("brd");
    const existing = this.boards.get(id);
    if (existing && existing.archivedAt === null) {
      throw new Error(`Board "${id}" already exists.`);
    }
    const board: Board = {
      id,
      name: input.name.trim() || "Untitled board",
      description: input.description ?? null,
      projectPath: input.projectPath ?? null,
      threadIds: [...new Set(input.threadIds ?? [])],
      pageOrder: [],
      sectionOrder: [],
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    this.append({ kind: "board", record: board });
    return board;
  }

  updateBoard(
    boardId: string,
    patch: {
      readonly name?: string;
      readonly description?: string | null;
      readonly projectPath?: string | null;
      readonly threadIds?: readonly string[];
      readonly pageOrder?: readonly string[];
      readonly sectionOrder?: readonly string[];
    },
  ): Board {
    const current = this.boards.get(boardId);
    if (!current || current.archivedAt !== null) {
      throw new Error(`Board "${boardId}" not found.`);
    }
    const updated: Board = {
      ...current,
      name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
      description: patch.description !== undefined ? patch.description : current.description,
      projectPath: patch.projectPath !== undefined ? patch.projectPath : current.projectPath,
      threadIds: patch.threadIds !== undefined ? [...new Set(patch.threadIds)] : current.threadIds,
      pageOrder: patch.pageOrder !== undefined ? [...patch.pageOrder] : current.pageOrder,
      sectionOrder: patch.sectionOrder !== undefined ? [...patch.sectionOrder] : current.sectionOrder,
      updatedAt: new Date().toISOString(),
    };
    this.append({ kind: "board", record: updated });
    return updated;
  }

  archiveBoard(boardId: string): Board {
    const current = this.boards.get(boardId);
    if (!current || current.archivedAt !== null) {
      throw new Error(`Board "${boardId}" not found.`);
    }
    const now = new Date().toISOString();
    const archived: Board = { ...current, archivedAt: now, updatedAt: now };
    this.append({ kind: "board", record: archived });
    return archived;
  }

  restoreBoard(boardId: string): Board {
    const current = this.boards.get(boardId);
    if (!current || current.archivedAt === null) {
      throw new Error(`Archived board "${boardId}" not found.`);
    }
    const now = new Date().toISOString();
    const restored: Board = { ...current, archivedAt: null, updatedAt: now };
    this.append({ kind: "board", record: restored });
    return restored;
  }

  // -------------------------------------------------------------------------
  // Pages (Paper-style separate canvases inside a board)

  createPage(input: CreatePageInput): Page {
    const board = this.boards.get(input.boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${input.boardId}" not found.`);
    }
    const now = new Date().toISOString();
    const id = input.id?.trim() || makeId("pag");
    const existing = this.pages.get(id);
    if (existing && existing.deletedAt === null) {
      if (existing.boardId !== board.id) {
        throw new Error(`Page "${id}" belongs to another board.`);
      }
      const updated: Page = {
        ...existing,
        title: input.title.trim() || existing.title,
        description: input.description !== undefined ? input.description : existing.description,
        updatedAt: now,
      };
      this.append({ kind: "page", record: updated });
      return updated;
    }
    const page: Page = {
      id,
      boardId: board.id,
      kind: input.kind ?? "page",
      title:
        input.kind === "divider"
          ? input.title.trim()
          : input.title.trim() || (input.kind === "storyboard" ? "Untitled storyboard" : "Untitled page"),
      description: input.description ?? null,
      requestPrompt: input.requestPrompt ?? null,
      requestStatus:
        input.requestStatus ??
        (input.kind === "storyboard" && input.requestPrompt?.trim() ? "pending" : null),
      sectionOrder: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.append({ kind: "page", record: page });
    if (!board.pageOrder.includes(page.id)) {
      this.append({
        kind: "board",
        record: {
          ...board,
          pageOrder: [...board.pageOrder, page.id],
          updatedAt: now,
        },
      });
    }
    return page;
  }

  updatePage(
    pageId: string,
    patch: {
      readonly title?: string;
      readonly description?: string | null;
      readonly requestPrompt?: string | null;
      readonly requestStatus?: "pending" | "ready" | null;
      readonly sectionOrder?: readonly string[];
    },
  ): Page {
    const current = this.pages.get(pageId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Page "${pageId}" not found.`);
    }
    const now = new Date().toISOString();
    const updated: Page = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() || current.title : current.title,
      description: patch.description !== undefined ? patch.description : current.description,
      requestPrompt:
        patch.requestPrompt !== undefined ? patch.requestPrompt : current.requestPrompt ?? null,
      requestStatus:
        patch.requestStatus !== undefined ? patch.requestStatus : current.requestStatus ?? null,
      sectionOrder:
        patch.sectionOrder !== undefined ? [...patch.sectionOrder] : current.sectionOrder,
      updatedAt: now,
    };
    this.append({ kind: "page", record: updated });
    return updated;
  }

  deletePage(pageId: string): Page {
    const current = this.pages.get(pageId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Page "${pageId}" not found.`);
    }
    const now = new Date().toISOString();
    const deleted: Page = { ...current, deletedAt: now, updatedAt: now };
    this.append({ kind: "page", record: deleted });
    const board = this.boards.get(current.boardId);
    if (board && board.pageOrder.includes(pageId)) {
      this.append({
        kind: "board",
        record: {
          ...board,
          pageOrder: board.pageOrder.filter((id) => id !== pageId),
          updatedAt: now,
        },
      });
    }
    return deleted;
  }

  arrangePages(boardId: string, order: readonly string[]): Board {
    const board = this.boards.get(boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${boardId}" not found.`);
    }
    const activeIds = new Set(
      [...this.pages.values()]
        .filter((p) => p.boardId === boardId && p.deletedAt === null)
        .map((p) => p.id),
    );
    const seen = new Set<string>();
    for (const id of order) {
      if (!activeIds.has(id)) {
        throw new Error(`Page "${id}" does not belong to board "${boardId}".`);
      }
      if (seen.has(id)) {
        throw new Error(`Duplicate page ID "${id}" in order.`);
      }
      seen.add(id);
    }
    if (seen.size !== activeIds.size) {
      const missing = [...activeIds].filter((id) => !seen.has(id));
      throw new Error(`Order is missing active page(s): ${missing.join(", ")}.`);
    }
    return this.updateBoard(boardId, { pageOrder: [...order] });
  }

  findOrCreatePageByTitle(boardId: string, title: string): Page {
    const clean = title.trim();
    const lower = clean.toLowerCase();
    for (const p of this.pages.values()) {
      if (
        p.boardId === boardId &&
        p.deletedAt === null &&
        p.kind !== "divider" &&
        p.title.toLowerCase() === lower
      ) {
        return p;
      }
    }
    return this.createPage({ boardId, title: clean || "Main" });
  }

  ensureDefaultPage(boardId: string, title = "Main"): Page {
    const board = this.boards.get(boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${boardId}" not found.`);
    }
    for (const id of board.pageOrder) {
      const p = this.pages.get(id);
      if (p && p.deletedAt === null && p.kind !== "divider") return p;
    }
    for (const p of this.pages.values()) {
      if (p.boardId === boardId && p.deletedAt === null && p.kind !== "divider") return p;
    }
    return this.createPage({ boardId, title });
  }

  // -------------------------------------------------------------------------
  // Sections

  createSection(input: CreateSectionInput): Section {
    const board = this.boards.get(input.boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${input.boardId}" not found.`);
    }

    let resolvedPage: Page | null = null;
    if (input.pageId) {
      const p = this.pages.get(input.pageId);
      if (!p || p.deletedAt !== null || p.boardId !== board.id) {
        throw new Error(`Page "${input.pageId}" not found in board "${board.id}".`);
      }
      resolvedPage = p;
    } else if (input.pageTitle && input.pageTitle.trim() !== "") {
      resolvedPage = this.findOrCreatePageByTitle(board.id, input.pageTitle);
    } else if (board.pageOrder.length > 0) {
      resolvedPage = this.ensureDefaultPage(board.id);
    }

    const now = new Date().toISOString();
    const id = input.id?.trim() || makeId("sec");
    const existing = this.sections.get(id);
    if (existing && existing.deletedAt === null) {
      // Idempotent update if same board and id.
      if (existing.boardId !== board.id) {
        throw new Error(`Section "${id}" belongs to another board.`);
      }
      const nextPageId =
        input.pageId !== undefined || input.pageTitle !== undefined
          ? (resolvedPage?.id ?? null)
          : existing.pageId;
      const updated: Section = {
        ...existing,
        pageId: nextPageId,
        title: input.title.trim() || existing.title,
        description: input.description !== undefined ? input.description : existing.description,
        columns: input.columns !== undefined ? input.columns : existing.columns,
        updatedAt: now,
      };
      this.append({ kind: "section", record: updated });
      if (resolvedPage && !resolvedPage.sectionOrder.includes(updated.id)) {
        this.append({
          kind: "page",
          record: {
            ...resolvedPage,
            sectionOrder: [...resolvedPage.sectionOrder, updated.id],
            updatedAt: now,
          },
        });
      }
      return updated;
    }
    const section: Section = {
      id,
      boardId: board.id,
      pageId: resolvedPage?.id ?? null,
      title: input.title.trim() || "Screens",
      description: input.description ?? null,
      columns: input.columns ?? null,
      screenOrder: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.append({ kind: "section", record: section });
    if (resolvedPage && !resolvedPage.sectionOrder.includes(section.id)) {
      const freshPage = this.pages.get(resolvedPage.id)!;
      this.append({
        kind: "page",
        record: {
          ...freshPage,
          sectionOrder: [...freshPage.sectionOrder, section.id],
          updatedAt: now,
        },
      });
    }
    const freshBoard = this.boards.get(board.id)!;
    if (!freshBoard.sectionOrder.includes(section.id)) {
      this.append({
        kind: "board",
        record: {
          ...freshBoard,
          sectionOrder: [...freshBoard.sectionOrder, section.id],
          updatedAt: now,
        },
      });
    }
    return section;
  }

  findOrCreateSectionByTitle(
    boardId: string,
    title: string,
    pageOpts?: { readonly pageId?: string | null; readonly pageTitle?: string | null },
  ): Section {
    const clean = title.trim();
    const lower = clean.toLowerCase();
    let targetPageId: string | null = null;
    if (pageOpts?.pageId) {
      targetPageId = pageOpts.pageId;
    } else if (pageOpts?.pageTitle && pageOpts.pageTitle.trim() !== "") {
      targetPageId = this.findOrCreatePageByTitle(boardId, pageOpts.pageTitle).id;
    }
    for (const sec of this.sections.values()) {
      if (
        sec.boardId === boardId &&
        sec.deletedAt === null &&
        sec.title.toLowerCase() === lower &&
        (targetPageId === null || sec.pageId === targetPageId)
      ) {
        return sec;
      }
    }
    return this.createSection({
      boardId,
      pageId: targetPageId,
      title: clean || "Screens",
    });
  }

  ensureDefaultSection(
    boardId: string,
    title = "Screens",
    pageOpts?: { readonly pageId?: string | null; readonly pageTitle?: string | null },
  ): Section {
    const board = this.boards.get(boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${boardId}" not found.`);
    }
    let targetPageId: string | null = null;
    if (pageOpts?.pageId) {
      targetPageId = pageOpts.pageId;
    } else if (pageOpts?.pageTitle && pageOpts.pageTitle.trim() !== "") {
      targetPageId = this.findOrCreatePageByTitle(boardId, pageOpts.pageTitle).id;
    }
    for (const id of board.sectionOrder) {
      const sec = this.sections.get(id);
      if (sec && sec.deletedAt === null) {
        if (targetPageId === null || sec.pageId === targetPageId) return sec;
      }
    }
    return this.createSection({
      boardId,
      pageId: targetPageId,
      title,
    });
  }

  // -------------------------------------------------------------------------
  // Screens

  upsertScreen(input: UpsertScreenInput): Screen {
    const board = this.boards.get(input.boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${input.boardId}" not found.`);
    }
    const section = this.sections.get(input.sectionId);
    if (!section || section.deletedAt !== null || section.boardId !== board.id) {
      throw new Error(`Section "${input.sectionId}" not found in board "${board.id}".`);
    }
    const now = new Date().toISOString();
    const id = input.id?.trim() || makeId("scr");
    const existing = this.screens.get(id);

    const nextHtml = input.html !== undefined ? input.html : existing?.html ?? null;
    const contentChanged = Boolean(
      existing &&
        (existing.image.hash !== input.image.hash ||
          (existing.html?.hash ?? null) !== (nextHtml?.hash ?? null)),
    );
    const prevVersion = existing?.version ?? 1;
    const nextVersion = existing ? (contentChanged ? prevVersion + 1 : prevVersion) : 1;
    const nextHistory =
      existing && contentChanged
        ? [
            {
              version: prevVersion,
              image: existing.image,
              html: existing.html ?? null,
              capturedAt: existing.capturedAt,
              summary: existing.note ?? existing.proposal?.summary ?? null,
            },
            ...(existing.history ?? []),
          ].slice(0, 10)
        : (existing?.history ?? []);

    // When base content is updated in place (e.g. after implementing feedback), clear superseded proposed variants
    // unless caller explicitly passed states, while keeping normal interactive UI states intact.
    const nextStates =
      input.states !== undefined
        ? [...input.states]
        : contentChanged
          ? (existing?.states ?? []).filter((s) => s.kind !== "proposed")
          : (existing?.states ?? []);
    const nextProposal =
      input.proposal !== undefined
        ? input.proposal
        : contentChanged
          ? null
          : (existing?.proposal ?? null);
    const nextDecision = contentChanged ? null : (existing?.decision ?? null);

    const screen: Screen = {
      id,
      boardId: board.id,
      sectionId: section.id,
      title: input.title.trim() || input.route || "Untitled screen",
      url: input.url ?? null,
      route: input.route ?? null,
      stateLabel: input.stateLabel ?? null,
      persona: input.persona ?? null,
      theme: input.theme ?? null,
      commit: input.commit ?? null,
      note: input.note ?? null,
      beat: input.beat ?? existing?.beat ?? null,
      proposal: nextProposal,
      decision: nextDecision,
      version: nextVersion,
      history: nextHistory,
      position: input.position ?? null,
      image: input.image,
      html: nextHtml,
      states: nextStates,
      captureSpec: input.captureSpec ?? null,
      capturedAt: input.capturedAt ?? now,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      deletedAt: null,
    };

    this.append({ kind: "screen", record: screen });

    // If screen moved sections, remove from old section order.
    if (existing && existing.sectionId !== section.id) {
      const oldSec = this.sections.get(existing.sectionId);
      if (oldSec && oldSec.screenOrder.includes(screen.id)) {
        this.append({
          kind: "section",
          record: {
            ...oldSec,
            screenOrder: oldSec.screenOrder.filter((sid) => sid !== screen.id),
            updatedAt: now,
          },
        });
      }
    }

    if (!section.screenOrder.includes(screen.id)) {
      this.append({
        kind: "section",
        record: {
          ...section,
          screenOrder: [...section.screenOrder, screen.id],
          updatedAt: now,
        },
      });
    }

    // Automatically mark a pending UI-requested Storyboard as "ready" once its first beat lands.
    if (section.pageId) {
      const parentPage = this.pages.get(section.pageId);
      if (parentPage && parentPage.deletedAt === null && parentPage.requestStatus === "pending") {
        this.append({
          kind: "page",
          record: {
            ...parentPage,
            requestStatus: "ready",
            updatedAt: now,
          },
        });
      }
    }

    this.append({
      kind: "board",
      record: { ...this.boards.get(board.id)!, updatedAt: now },
    });

    return screen;
  }

  deleteScreen(screenId: string): Screen {
    const current = this.screens.get(screenId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Screen "${screenId}" not found.`);
    }
    const now = new Date().toISOString();
    const deleted: Screen = { ...current, deletedAt: now, updatedAt: now };
    this.append({ kind: "screen", record: deleted });
    const section = this.sections.get(current.sectionId);
    if (section && section.screenOrder.includes(screenId)) {
      this.append({
        kind: "section",
        record: {
          ...section,
          screenOrder: section.screenOrder.filter((id) => id !== screenId),
          updatedAt: now,
        },
      });
    }
    return deleted;
  }

  restoreScreen(screenId: string): Screen {
    const current = this.screens.get(screenId);
    if (!current) {
      throw new Error(`Screen "${screenId}" not found.`);
    }
    if (current.deletedAt === null) {
      return current;
    }
    const now = new Date().toISOString();
    let targetSection = this.sections.get(current.sectionId);
    if (!targetSection || targetSection.deletedAt !== null) {
      targetSection = this.ensureDefaultSection(current.boardId, "Screens");
    }
    const restored: Screen = {
      ...current,
      sectionId: targetSection.id,
      deletedAt: null,
      updatedAt: now,
    };
    this.append({ kind: "screen", record: restored });
    if (!targetSection.screenOrder.includes(screenId)) {
      this.append({
        kind: "section",
        record: {
          ...targetSection,
          screenOrder: [...targetSection.screenOrder, screenId],
          updatedAt: now,
        },
      });
    }
    return restored;
  }

  getScreen(screenId: string): Screen | null {
    const found = this.screens.get(screenId);
    return found && found.deletedAt === null ? found : null;
  }

  upsertScreenState(
    screenId: string,
    input: {
      readonly id?: string;
      readonly kind?: ScreenStateKind;
      readonly label: string;
      readonly description?: string | null;
      readonly recommended?: boolean;
      readonly image?: ScreenImage | null;
      readonly html?: ScreenHtml | null;
      readonly targetScreenId?: string | null;
      readonly captureSpec?: CaptureSpec | null;
    },
  ): Screen {
    const current = this.screens.get(screenId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Screen "${screenId}" not found.`);
    }
    const label = input.label.trim();
    if (!label) throw new Error("State label is required.");
    const now = new Date().toISOString();
    let existingList = [...(current.states ?? [])];
    const stateId = input.id?.trim() || makeId("stt");
    const prevIdx = existingList.findIndex(
      (s) => s.id === stateId || s.label.toLowerCase() === label.toLowerCase(),
    );
    const kind: ScreenStateKind =
      input.kind ?? (prevIdx >= 0 ? existingList[prevIdx]!.kind : undefined) ?? "state";
    const resolvedId = prevIdx >= 0 ? existingList[prevIdx]!.id : stateId;
    const isRecommended =
      input.recommended !== undefined
        ? Boolean(input.recommended)
        : prevIdx >= 0
          ? Boolean(existingList[prevIdx]!.recommended)
          : false;
    if (isRecommended) {
      existingList = existingList.map((s) =>
        s.id === resolvedId ? s : s.recommended ? { ...s, recommended: false } : s,
      );
    }
    const variant: ScreenStateVariant = {
      id: resolvedId,
      kind,
      label,
      description: input.description ?? null,
      ...(isRecommended ? { recommended: true } : {}),
      image: input.image ?? null,
      html: input.html ?? null,
      targetScreenId: input.targetScreenId ?? null,
      captureSpec: input.captureSpec ?? null,
      createdAt: prevIdx >= 0 ? existingList[prevIdx]!.createdAt : now,
    };
    if (prevIdx >= 0) existingList[prevIdx] = variant;
    else existingList.push(variant);

    const nextProposal: ScreenProposal | null =
      kind === "proposed"
        ? {
            kind: current.proposal?.kind ?? "change",
            summary: input.description ?? current.proposal?.summary ?? null,
          }
        : current.proposal ?? null;

    let nextDecision = current.decision ?? null;
    if (kind === "proposed") {
      const prevRec = nextDecision?.recommendedStateId ?? null;
      const nextRec = isRecommended ? resolvedId : prevRec;
      nextDecision = {
        status: nextDecision?.status === "picked" ? "picked" : "open",
        pickedStateId: nextDecision?.status === "picked" ? nextDecision.pickedStateId : null,
        recommendedStateId: nextRec,
        updatedAt: now,
      };
    }

    const updated: Screen = {
      ...current,
      proposal: nextProposal,
      decision: nextDecision,
      states: existingList,
      updatedAt: now,
    };
    this.append({ kind: "screen", record: updated });
    return updated;
  }

  setScreenDecision(screenId: string, pickedStateId: string | null): Screen {
    const current = this.screens.get(screenId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Screen "${screenId}" not found.`);
    }
    const states = current.states ?? [];
    if (
      pickedStateId !== null &&
      pickedStateId !== "current" &&
      !states.some((s) => s.id === pickedStateId)
    ) {
      throw new Error(`State "${pickedStateId}" not found on screen "${screenId}".`);
    }
    const now = new Date().toISOString();
    const recommendedStateId =
      current.decision?.recommendedStateId ??
      states.find((s) => s.kind === "proposed" && s.recommended)?.id ??
      null;
    const updated: Screen = {
      ...current,
      decision: {
        status: pickedStateId ? "picked" : "open",
        pickedStateId,
        recommendedStateId,
        updatedAt: now,
      },
      updatedAt: now,
    };
    this.append({ kind: "screen", record: updated });
    return updated;
  }

  deleteScreenState(screenId: string, stateId: string): Screen {
    const current = this.screens.get(screenId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Screen "${screenId}" not found.`);
    }
    const now = new Date().toISOString();
    const updated: Screen = {
      ...current,
      states: (current.states ?? []).filter((s) => s.id !== stateId),
      updatedAt: now,
    };
    this.append({ kind: "screen", record: updated });
    return updated;
  }

  // -------------------------------------------------------------------------
  // Annotations (Plannotator-style message bubbles + screen-local vector markup)

  listAnnotations(
    boardId: string,
    filter?: { readonly screenId?: string; readonly status?: "open" | "resolved" },
  ): ScreenAnnotation[] {
    const out: ScreenAnnotation[] = [];
    for (const a of this.annotations.values()) {
      if (a.boardId !== boardId || a.deletedAt !== null) continue;
      if (filter?.screenId && a.screenId !== filter.screenId) continue;
      if (filter?.status && a.status !== filter.status) continue;
      out.push(a);
    }
    return out.sort((a, b) => a.number - b.number || a.createdAt.localeCompare(b.createdAt));
  }

  getAnnotation(annotationId: string): ScreenAnnotation | null {
    const found = this.annotations.get(annotationId);
    return found && found.deletedAt === null ? found : null;
  }

  createAnnotation(input: {
    readonly id?: string;
    readonly boardId: string;
    readonly screenId: string;
    readonly anchor: Point;
    readonly author?: string;
    readonly body: string;
    readonly markup?: readonly MarkupElement[];
  }): ScreenAnnotation {
    const board = this.boards.get(input.boardId);
    if (!board || board.archivedAt !== null) {
      throw new Error(`Board "${input.boardId}" not found.`);
    }
    const screen = this.screens.get(input.screenId);
    if (!screen || screen.deletedAt !== null || screen.boardId !== board.id) {
      throw new Error(`Screen "${input.screenId}" not found in board "${board.id}".`);
    }

    // Sequential per-screen bubble number (1, 2, 3...)
    let maxNum = 0;
    for (const existing of this.annotations.values()) {
      if (existing.screenId === screen.id && existing.number > maxNum) {
        maxNum = existing.number;
      }
    }

    const now = new Date().toISOString();
    const annotation: ScreenAnnotation = {
      id: input.id?.trim() || makeId("ann"),
      boardId: board.id,
      screenId: screen.id,
      number: maxNum + 1,
      anchor: {
        x: Math.min(1, Math.max(0, input.anchor.x)),
        y: Math.min(1, Math.max(0, input.anchor.y)),
      },
      author: input.author?.trim() || "Reviewer",
      body: input.body.trim(),
      markup: [...(input.markup ?? [])],
      replies: [],
      status: "open",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    this.append({ kind: "annotation", record: annotation });
    this.append({ kind: "board", record: { ...board, updatedAt: now } });
    return annotation;
  }

  replyAnnotation(
    annotationId: string,
    input: { readonly author?: string; readonly body: string },
  ): ScreenAnnotation {
    const current = this.annotations.get(annotationId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Annotation "${annotationId}" not found.`);
    }
    const body = input.body.trim();
    if (!body) throw new Error("Reply body cannot be empty.");
    const now = new Date().toISOString();
    const reply: AnnotationReply = {
      id: makeId("rep"),
      author: input.author?.trim() || "Reviewer",
      body,
      createdAt: now,
    };
    const updated: ScreenAnnotation = {
      ...current,
      replies: [...current.replies, reply],
      updatedAt: now,
    };
    this.append({ kind: "annotation", record: updated });
    return updated;
  }

  updateAnnotation(
    annotationId: string,
    patch: { readonly status?: "open" | "resolved"; readonly body?: string },
  ): ScreenAnnotation {
    const current = this.annotations.get(annotationId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Annotation "${annotationId}" not found.`);
    }
    const now = new Date().toISOString();
    const updated: ScreenAnnotation = {
      ...current,
      status: patch.status ?? current.status,
      body: patch.body !== undefined ? patch.body.trim() : current.body,
      updatedAt: now,
    };
    this.append({ kind: "annotation", record: updated });
    return updated;
  }

  deleteAnnotation(annotationId: string): ScreenAnnotation {
    const current = this.annotations.get(annotationId);
    if (!current || current.deletedAt !== null) {
      throw new Error(`Annotation "${annotationId}" not found.`);
    }
    const now = new Date().toISOString();
    const deleted: ScreenAnnotation = { ...current, deletedAt: now, updatedAt: now };
    this.append({ kind: "annotation", record: deleted });
    return deleted;
  }
}
