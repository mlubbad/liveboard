// Right-side collapsible Comments panel showing all board threads, unread agent replies
// with agent brand marks, and 1-click jump straight to the Page, Screen, and open bubble.
// Strictly host-neutral.

import { memo, useMemo, useState } from "react";
import { IconCheckCheck, IconCheckCircle, IconComment, IconCommentFill, IconX } from "@pierre/icons";
import type { AgentHarnessId, ScreenAnnotation } from "@liveboard/core";
import {
  AgentIcon,
  latestAgentActivityAt,
  latestAgentReply,
  resolveAgentFromAuthor,
} from "./AgentIcons";

export type CommentsFilter = "all" | "unread" | "open" | "resolved";

export interface CommentFeedItem {
  readonly annotation: ScreenAnnotation;
  readonly pageId: string;
  readonly pageTitle: string;
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly screenId: string;
  readonly screenTitle: string;
  readonly unread: boolean;
}

export const CommentsPanel = memo(function CommentsPanel({
  items,
  activePageId,
  connectedAgents,
  onJumpToComment,
  onMarkAllRead,
  onClose,
}: {
  items: readonly CommentFeedItem[];
  activePageId: string;
  connectedAgents: readonly AgentHarnessId[];
  onJumpToComment: (item: CommentFeedItem) => void;
  onMarkAllRead: () => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<CommentsFilter>("all");

  const counts = useMemo(() => {
    let unread = 0;
    let open = 0;
    let resolved = 0;
    for (const item of items) {
      if (item.unread) unread += 1;
      if (item.annotation.status === "resolved") resolved += 1;
      else open += 1;
    }
    return { all: items.length, unread, open, resolved };
  }, [items]);

  const filtered = useMemo(() => {
    const list = items.filter((item) => {
      switch (filter) {
        case "unread":
          return item.unread;
        case "open":
          return item.annotation.status === "open";
        case "resolved":
          return item.annotation.status === "resolved";
        case "all":
          return true;
      }
    });
    return [...list].sort((a, b) => {
      if (a.unread !== b.unread) return a.unread ? -1 : 1;
      if (a.annotation.status !== b.annotation.status) {
        return a.annotation.status === "open" ? -1 : 1;
      }
      const aTime = latestAgentActivityAt(a.annotation) ?? a.annotation.updatedAt;
      const bTime = latestAgentActivityAt(b.annotation) ?? b.annotation.updatedAt;
      return bTime.localeCompare(aTime);
    });
  }, [filter, items]);

  return (
    <aside
      className="lb-comments-panel"
      data-comments-panel=""
      aria-label="Board comments"
    >
      <div className="lb-comments-head">
        <div className="lb-comments-head-title">
          <span>Comments</span>
          {counts.unread > 0 && (
            <span
              className="lb-comments-unread-badge"
              data-comments-unread-total=""
              title={`${counts.unread} unread agent ${counts.unread === 1 ? "reply" : "replies"}`}
            >
              <IconCommentFill size={10} />
              <span>{counts.unread}</span>
            </span>
          )}
        </div>
        <div className="lb-comments-head-actions">
          {counts.unread > 0 && (
            <button
              type="button"
              className="lb-icon-btn"
              data-comments-mark-all-read=""
              title="Mark all replies read"
              aria-label="Mark all replies read"
              onClick={onMarkAllRead}
            >
              <IconCheckCheck size={14} />
            </button>
          )}
          <button
            type="button"
            className="lb-icon-btn"
            data-comments-close=""
            title="Close comments"
            aria-label="Close comments"
            onClick={onClose}
          >
            <IconX size={14} />
          </button>
        </div>
      </div>

      <div className="lb-comments-filters" role="tablist" aria-label="Filter comments">
        {(
          [
            ["all", "All", counts.all],
            ["unread", "New", counts.unread],
            ["open", "Open", counts.open],
            ["resolved", "Done", counts.resolved],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            data-comments-filter={key}
            className={`lb-comments-filter-btn ${filter === key ? "lb-comments-filter-btn-active" : ""}`}
            onClick={() => setFilter(key)}
          >
            <span>{label}</span>
            {count > 0 && (
              <span
                className={`lb-comments-filter-count ${key === "unread" ? "lb-comments-filter-count-new" : ""}`}
              >
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="lb-comments-list">
        {filtered.length === 0 ? (
          <div className="lb-comments-empty" data-comments-empty="">
            <IconComment size={18} className="lb-comments-empty-icon" />
            <p>
              {filter === "unread"
                ? "All caught up — no unseen agent replies."
                : filter === "resolved"
                  ? "No resolved comments yet."
                  : "No comments yet. Press C to drop a comment on any screen."}
            </p>
          </div>
        ) : (
          filtered.map((item) => {
            const { annotation: ann } = item;
            const agentReply = latestAgentReply(ann);
            const agentId = agentReply
              ? resolveAgentFromAuthor(agentReply.author, connectedAgents)
              : resolveAgentFromAuthor(ann.author, connectedAgents);
            const isOtherPage = item.pageId !== activePageId;
            return (
              <button
                key={ann.id}
                type="button"
                className={`lb-comment-row ${item.unread ? "lb-comment-row-unread" : ""} ${ann.status === "resolved" ? "lb-comment-row-resolved" : ""}`}
                data-comment-item={ann.id}
                data-comment-unread={item.unread ? "1" : undefined}
                onClick={() => onJumpToComment(item)}
              >
                <div className="lb-comment-row-top">
                  <span className="lb-comment-row-left">
                    <span className="lb-comment-num">#{ann.number}</span>
                    <span className="lb-comment-loc" title={`${item.pageTitle} · ${item.screenTitle}`}>
                      {isOtherPage ? `${item.pageTitle} · ${item.screenTitle}` : item.screenTitle}
                    </span>
                  </span>
                  {item.unread ? (
                    <span className="lb-comment-new-tag">New</span>
                  ) : ann.status === "resolved" ? (
                    <span className="lb-comment-resolved-icon" aria-label="Resolved">
                      <IconCheckCircle size={12} />
                    </span>
                  ) : null}
                </div>

                <p className="lb-comment-body">
                  {ann.body || "Visual markup attached"}
                </p>

                {agentReply && (
                  <div className="lb-comment-agent-reply" data-comment-agent-reply={ann.id}>
                    <span className="lb-comment-agent-head">
                      {agentId && (
                        <span className="lb-comment-agent-icon" data-reply-agent-icon={agentId}>
                          <AgentIcon agent={agentId} size={13} />
                        </span>
                      )}
                      <span className="lb-comment-agent-author">{agentReply.author}</span>
                    </span>
                    <p className="lb-comment-agent-text">{agentReply.body}</p>
                  </div>
                )}

                {!agentReply && ann.replies.length > 0 && (
                  <div className="lb-comment-reply-meta">
                    {ann.replies.length} {ann.replies.length === 1 ? "reply" : "replies"}
                  </div>
                )}
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
});
