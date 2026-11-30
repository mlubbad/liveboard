// Paper-inspired "Connect your agent" modal with Plannotator Inbox's agent icons,
// one-click auto-install, expandable manual setup, and copyable connect/starter prompts.
// Strictly host-neutral — zero fetch, EventSource, location, or localStorage calls.

import { useCallback, useEffect, useState } from "react";
import { IconArrowUpRight, IconCheck, IconCopy, IconMinus, IconPlus, IconX } from "@pierre/icons";
import type {
  AgentConnectionsStatus,
  AgentHarnessId,
  LiveboardHost,
} from "@liveboard/core";
import { AgentIcon } from "./AgentIcons";

type ModalLoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly data: AgentConnectionsStatus };

const STARTER_PROMPTS = [
  "Create a storyboard in Liveboard for our main user workflow",
  "Map every route of my local app into Liveboard Pages",
  "Check open Liveboard comments on the screen I'm viewing",
] as const;

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function ConnectAgentsModal({
  host,
  onClose,
  onStatusUpdated,
}: {
  host: LiveboardHost;
  onClose: () => void;
  onStatusUpdated?: (status: AgentConnectionsStatus) => void;
}) {
  const [loadState, setLoadState] = useState<ModalLoadState>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<AgentHarnessId>("claude");
  const [installingId, setInstallingId] = useState<AgentHarnessId | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!host.getAgentConnections) return;
    try {
      const data = await host.getAgentConnections();
      setLoadState({ kind: "ready", data });
      onStatusUpdated?.(data);
    } catch (err) {
      setLoadState({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not load agent status.",
      });
    }
  }, [host, onStatusUpdated]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Close on Escape (capture phase so underlying canvas/focus listeners don't intercept).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const handleCopy = useCallback(async (key: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1600);
    }
  }, []);

  const handleInstall = useCallback(
    async (agentId: AgentHarnessId) => {
      if (!host.installAgentMcp || installingId) return;
      setInstallingId(agentId);
      setInstallError(null);
      try {
        const next = await host.installAgentMcp(agentId, "stdio");
        setLoadState({ kind: "ready", data: next });
        onStatusUpdated?.(next);
      } catch (err) {
        setInstallError(err instanceof Error ? err.message : "Failed to install MCP config.");
      } finally {
        setInstallingId(null);
      }
    },
    [host, installingId, onStatusUpdated],
  );

  const data = loadState.kind === "ready" ? loadState.data : null;
  const activeAgent =
    data?.agents.find((a) => a.id === selectedId) ?? data?.agents[0] ?? null;

  return (
    <div
      className="lb-modal-backdrop"
      data-connect-modal=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="lb-connect-title"
      onClick={onClose}
    >
      <div className="lb-connect-modal" onClick={(e) => e.stopPropagation()}>
        <header className="lb-connect-head">
          <h2 id="lb-connect-title" className="lb-connect-title">
            Connect your agent
          </h2>
          <button
            type="button"
            className="lb-icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <IconX size={15} />
          </button>
        </header>

        {loadState.kind === "loading" && (
          <div className="lb-connect-state">Checking installed agents…</div>
        )}

        {loadState.kind === "error" && (
          <div className="lb-connect-state">
            <p>{loadState.message}</p>
            <button type="button" className="lb-btn" onClick={() => void loadStatus()}>
              Try again
            </button>
          </div>
        )}

        {data && activeAgent && (
          <div className="lb-connect-body">
            <nav className="lb-connect-rail" aria-label="Supported agents">
              {data.agents.map((agent) => {
                const isSelected = agent.id === activeAgent.id;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    className={`lb-connect-agent-btn ${isSelected ? "lb-connect-agent-active" : ""}`}
                    data-agent-tab={agent.id}
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => {
                      setSelectedId(agent.id);
                      setInstallError(null);
                      setManualOpen(agent.id === "other");
                    }}
                  >
                    <span className="lb-connect-agent-glyph">
                      <AgentIcon agent={agent.id} size={16} />
                    </span>
                    <span className="lb-connect-agent-name">{agent.label}</span>
                    {agent.connected && (
                      <span
                        className="lb-connect-connected-mark"
                        data-agent-connected={agent.id}
                        title="Connected"
                        aria-label="Connected"
                      >
                        <IconCheck size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="lb-connect-panel" data-agent-panel={activeAgent.id}>
              {/* Step 1: Server running */}
              <div className="lb-connect-step">
                <span className="lb-step-badge lb-step-done" aria-hidden="true">
                  <IconCheck size={12} />
                </span>
                <div className="lb-step-content">
                  <div className="lb-step-title">Liveboard running locally</div>
                  <div className="lb-step-sub">
                    <code>{data.mcpUrl}</code> · zero auth required on localhost
                  </div>
                </div>
              </div>

              {/* Step 2: Connect selected agent */}
              <div className="lb-connect-step">
                <span
                  className={`lb-step-badge ${activeAgent.connected ? "lb-step-done" : ""}`}
                  aria-hidden="true"
                >
                  {activeAgent.connected ? <IconCheck size={12} /> : "2"}
                </span>
                <div className="lb-step-content">
                  <div className="lb-step-title">
                    {activeAgent.id === "other"
                      ? "Connect any MCP client"
                      : `Connect to ${activeAgent.label}`}
                  </div>

                  {activeAgent.canAutoInstall && (
                    <div className="lb-connect-card">
                      <div className="lb-connect-card-copy">
                        <div className="lb-connect-card-main">{activeAgent.description}</div>
                        {activeAgent.connected && activeAgent.configPath && (
                          <div className="lb-connect-card-status" data-agent-installed-status="">
                            <IconCheck size={12} />
                            <span>Connected in {activeAgent.configPath}</span>
                          </div>
                        )}
                        {!activeAgent.connected && activeAgent.note && (
                          <div className="lb-connect-card-note">{activeAgent.note}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`lb-connect-install-btn ${activeAgent.connected ? "lb-connect-install-done" : ""}`}
                        data-agent-install-btn={activeAgent.id}
                        disabled={installingId !== null}
                        onClick={() => void handleInstall(activeAgent.id)}
                      >
                        <AgentIcon agent={activeAgent.id} size={15} />
                        <span>
                          {installingId === activeAgent.id
                            ? "Adding…"
                            : activeAgent.connected
                              ? `Added to ${activeAgent.label}`
                              : `Add to ${activeAgent.label}`}
                        </span>
                      </button>
                    </div>
                  )}

                  {activeAgent.connected && activeAgent.canAutoInstall && (
                    <div
                      className="lb-connect-reload"
                      data-agent-reload-hint={activeAgent.id}
                    >
                      {activeAgent.id === "claude" ? (
                        <>
                          <span className="lb-connect-reload-text">
                            Already open in Claude Code? Run{" "}
                            <code className="lb-connect-reload-code">/reload-plugins</code> so it
                            picks up Liveboard right away.
                          </span>
                          <button
                            type="button"
                            className="lb-chip-btn"
                            data-copy-reload-cmd=""
                            onClick={() => void handleCopy("reload-claude", "/reload-plugins")}
                          >
                            {copiedKey === "reload-claude" ? (
                              <IconCheck size={12} />
                            ) : (
                              <IconCopy size={12} />
                            )}
                            <span>{copiedKey === "reload-claude" ? "Copied" : "Copy"}</span>
                          </button>
                        </>
                      ) : (
                        <span className="lb-connect-reload-text">
                          Already open in {activeAgent.label}? Start a new session or reload MCP
                          servers to pick up Liveboard.
                        </span>
                      )}
                    </div>
                  )}

                  {installError && (
                    <div className="lb-connect-error" role="alert">
                      {installError}
                    </div>
                  )}

                  {/* Manual install collapsible card */}
                  <div className="lb-connect-manual">
                    <button
                      type="button"
                      className="lb-connect-manual-toggle"
                      data-manual-toggle=""
                      aria-expanded={manualOpen}
                      onClick={() => setManualOpen((v) => !v)}
                    >
                      <span>
                        {activeAgent.canAutoInstall ? "Or, install manually" : "Connection details"}
                      </span>
                      {manualOpen ? <IconMinus size={14} /> : <IconPlus size={14} />}
                    </button>

                    {manualOpen && (
                      <div className="lb-connect-manual-body" data-manual-body="">
                        <div className="lb-connect-manual-head">
                          <span className="lb-connect-manual-label">{activeAgent.manualLabel}</span>
                          <div className="lb-connect-manual-actions">
                            {activeAgent.deepLinkUrl && (
                              <a
                                href={activeAgent.deepLinkUrl}
                                className="lb-chip-btn"
                                onClick={(e) => {
                                  if (host.openExternalUrl) {
                                    e.preventDefault();
                                    host.openExternalUrl(activeAgent.deepLinkUrl!);
                                  }
                                }}
                              >
                                <IconArrowUpRight size={12} />
                                <span>Open app link</span>
                              </a>
                            )}
                            <button
                              type="button"
                              className="lb-chip-btn"
                              data-copy-manual=""
                              onClick={() => void handleCopy("manual", activeAgent.manualSnippet)}
                            >
                              {copiedKey === "manual" ? <IconCheck size={12} /> : <IconCopy size={12} />}
                              <span>{copiedKey === "manual" ? "Copied" : "Copy"}</span>
                            </button>
                          </div>
                        </div>
                        <pre className="lb-connect-code">{activeAgent.manualSnippet}</pre>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Step 3: Copy connect prompt / starter prompts */}
              <div className="lb-connect-step">
                <span
                  className={`lb-step-badge ${activeAgent.connected ? "lb-step-done" : ""}`}
                  aria-hidden="true"
                >
                  {activeAgent.connected ? <IconCheck size={12} /> : "3"}
                </span>
                <div className="lb-step-content">
                  <div className="lb-step-title">Run your first prompt</div>
                  <div className="lb-step-sub">
                    Click any prompt to copy and paste into {activeAgent.id === "other" ? "your agent" : activeAgent.label}:
                  </div>

                  <div className="lb-prompt-list">
                    <button
                      type="button"
                      className="lb-prompt-pill lb-prompt-pill-featured"
                      data-copy-connect-prompt=""
                      onClick={() => void handleCopy("connect-prompt", data.connectPrompt)}
                    >
                      {copiedKey === "connect-prompt" ? (
                        <IconCheck size={13} />
                      ) : (
                        <IconCopy size={13} />
                      )}
                      <span>
                        {copiedKey === "connect-prompt"
                          ? "Copied connect prompt"
                          : "Copy connect prompt (paste into any agent to self-connect)"}
                      </span>
                    </button>

                    {STARTER_PROMPTS.map((prompt, idx) => {
                      const key = `starter-${idx}`;
                      const copied = copiedKey === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          className="lb-prompt-pill"
                          data-copy-starter={idx}
                          onClick={() => void handleCopy(key, prompt)}
                        >
                          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                          <span>{copied ? "Copied!" : prompt}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        <footer className="lb-connect-foot">
          <span className="lb-connect-foot-hint">
            Supports MCP 2026-07-28 &amp; 2025-11-25 · stdio + Streamable HTTP
          </span>
          <button
            type="button"
            className="lb-btn lb-btn-primary lb-connect-done-btn"
            data-connect-done=""
            onClick={onClose}
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
