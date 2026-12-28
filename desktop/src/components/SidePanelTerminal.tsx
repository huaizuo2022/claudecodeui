import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  AlertCircle,
  PanelBottom,
  PanelRight,
  Plus,
  RotateCw,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

type TerminalTab = {
  id: string;
  title: string;
  status: 'connecting' | 'live' | 'exited' | 'error';
  errorMessage?: string;
  restartKey: number;
};

function buildXtermTheme(isDark: boolean) {
  if (typeof window !== 'undefined') {
    const cs = window.getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--term-bg').trim();
    const fg = cs.getPropertyValue('--term-fg').trim();
    const cursor = cs.getPropertyValue('--term-cursor').trim();
    const selection = cs.getPropertyValue('--term-selection').trim();
    if (bg && fg) {
      return {
        background: bg,
        foreground: fg,
        cursor: cursor || fg,
        selectionBackground:
          selection || (isDark ? 'rgba(91, 154, 255, 0.28)' : 'rgba(0, 96, 226, 0.18)'),
      };
    }
  }
  return isDark
    ? {
        background: '#141416',
        foreground: '#e4e4e7',
        cursor: '#f4f4f5',
        selectionBackground: 'rgba(91, 154, 255, 0.28)',
      }
    : {
        background: '#fafafa',
        foreground: '#18181b',
        cursor: '#18181b',
        selectionBackground: 'rgba(0, 96, 226, 0.18)',
      };
}

function TerminalInstance({
  tab,
  active,
  projectPath,
  isDark,
  onStatusChange,
  onRegisterClear,
}: {
  tab: TerminalTab;
  active: boolean;
  projectPath: string;
  isDark: boolean;
  onStatusChange: (status: TerminalTab['status'], errorMessage?: string) => void;
  onRegisterClear: (fn: (() => void) | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const statusCbRef = useRef(onStatusChange);
  statusCbRef.current = onStatusChange;

  // Live-update xterm colors when dark/light mode OR color palette flips without killing the PTY!
  useEffect(() => {
    const sync = () => {
      if (termRef.current) {
        termRef.current.options.theme = buildXtermTheme(isDark);
      }
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette'],
    });
    return () => obs.disconnect();
  }, [isDark]);

  // Refit & focus when tab becomes visible
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      const el = hostRef.current;
      if (!el || el.clientWidth < 40 || el.clientHeight < 40) return;
      try {
        fitRef.current?.fit();
        const t = termRef.current;
        const ws = wsRef.current;
        if (t && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: t.cols, rows: t.rows }));
        }
        t?.focus();
      } catch {
        // Ignore fit race.
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !projectPath) return;

    let disposed = false;
    let initSent = false;
    let fitTimer: number | null = null;

    const term = new XTerm({
      fontFamily: '"JetBrains Mono Variable", "SF Mono", Menlo, Monaco, monospace',
      fontSize: 12.5,
      lineHeight: 1.35,
      cursorBlink: true,
      scrollback: 5000,
      theme: buildXtermTheme(isDark),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

    onRegisterClear(() => term.clear());
    statusCbRef.current('connecting');

    const token = window.localStorage.getItem('auth-token') || '';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${proto}//${window.location.host}/shell${token ? `?token=${encodeURIComponent(token)}` : ''}`,
    );
    wsRef.current = ws;

    const sendInitOrResize = () => {
      if (disposed || ws.readyState !== WebSocket.OPEN) return;
      if (el.clientWidth < 40 || el.clientHeight < 40) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      const cols = Math.max(20, term.cols || 80);
      const rows = Math.max(6, term.rows || 24);
      if (!initSent) {
        initSent = true;
        ws.send(
          JSON.stringify({
            type: 'init',
            projectPath,
            sessionId: `desktop-term-${tab.id}`,
            provider: 'plain-shell',
            isPlainShell: true,
            forceRestart: tab.restartKey > 0,
            cols,
            rows,
          }),
        );
        statusCbRef.current('live');
      } else {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    };

    ws.onopen = () => {
      if (disposed) return;
      sendInitOrResize();
      // Retry after CSS panel transition (280ms) if container was still expanding at t=0.
      fitTimer = window.setTimeout(sendInitOrResize, 320);
    };

    ws.onmessage = (evt) => {
      if (disposed) return;
      try {
        const msg = JSON.parse(String(evt.data)) as {
          type?: string;
          data?: string;
          message?: string;
          error?: string;
        };
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
          statusCbRef.current('live');
        } else if (msg.type === 'error') {
          const errText = msg.message || msg.error || '终端初始化失败';
          term.writeln(`\r\n\x1b[31m[错误] ${errText}\x1b[0m`);
          statusCbRef.current('error', errText);
        } else if (msg.type === 'exit') {
          term.writeln('\r\n\x1b[90m[进程已退出]\x1b[0m');
          statusCbRef.current('exited');
        }
      } catch {
        term.write(String(evt.data));
      }
    };

    ws.onerror = () => {
      if (!disposed) {
        statusCbRef.current('error', '无法连接到本地终端服务 (/shell)');
      }
    };

    ws.onclose = (evt) => {
      if (!disposed) {
        if (evt.code === 1008 || evt.code === 4001) {
          statusCbRef.current('error', '终端鉴权失败，请重新登录');
        } else if (!initSent) {
          statusCbRef.current('error', '终端连接已断开');
        } else {
          statusCbRef.current('exited');
        }
      }
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    let resizeTimer: number | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        sendInitOrResize();
      }, 60);
    });
    ro.observe(el);

    return () => {
      disposed = true;
      onRegisterClear(null);
      if (fitTimer !== null) window.clearTimeout(fitTimer);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      ro.disconnect();
      dataSub.dispose();
      ws.close();
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [projectPath, tab.id, tab.restartKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className="k-term-pane"
      style={{ display: active ? 'flex' : 'none' }}
    >
      <div ref={hostRef} className="k-term-canvas" />
    </div>
  );
}

let terminalSeq = 1;

export function SidePanelTerminal({
  projectPath,
  isDark,
  docked,
  onToggleDock,
  onCloseDock,
}: {
  projectPath: string;
  isDark: boolean;
  docked: 'side' | 'bottom';
  onToggleDock?: () => void;
  onCloseDock?: () => void;
}) {
  const [tabs, setTabs] = useState<TerminalTab[]>(() => [
    { id: `t-${terminalSeq++}`, title: 'zsh 1', status: 'connecting', restartKey: 0 },
  ]);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const clearFnsRef = useRef<Map<string, () => void>>(new Map());

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];

  const addTab = () => {
    const nextNum = tabs.length + 1;
    const next: TerminalTab = {
      id: `t-${terminalSeq++}`,
      title: `zsh ${nextNum}`,
      status: 'connecting',
      restartKey: 0,
    };
    setTabs((prev) => [...prev, next]);
    setActiveId(next.id);
  };

  const closeTab = (id: string) => {
    setTabs((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      if (activeId === id) {
        setActiveId(next[Math.min(idx, next.length - 1)].id);
      }
      return next;
    });
  };

  const restartActive = () => {
    if (!activeTab) return;
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? { ...t, status: 'connecting', errorMessage: undefined, restartKey: t.restartKey + 1 }
          : t,
      ),
    );
  };

  const updateTabStatus = useCallback(
    (id: string, status: TerminalTab['status'], errorMessage?: string) => {
      setTabs((prev) =>
        prev.map((t) => (t.id === id ? { ...t, status, errorMessage } : t)),
      );
    },
    [],
  );

  return (
    <div className="k-term-ws" data-docked={docked}>
      {/* Kettu panel.tab multi-terminal strip */}
      <div className="k-term-bar">
        <div className="k-term-tabs" role="tablist">
          {tabs.map((t) => {
            const selected = t.id === activeTab?.id;
            return (
              <div
                key={t.id}
                className="k-term-tab"
                data-selected={selected ? 'true' : undefined}
                role="tab"
                aria-selected={selected}
              >
                <button
                  type="button"
                  className="k-term-tab__btn"
                  onClick={() => setActiveId(t.id)}
                >
                  <TerminalIcon size={12} />
                  <span>{t.title}</span>
                  <i className="k-term-tab__dot" data-status={t.status} />
                </button>
                {tabs.length > 1 && (
                  <button
                    type="button"
                    className="k-term-tab__close"
                    aria-label={`关闭 ${t.title}`}
                    onClick={() => closeTab(t.id)}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="k-icon-btn"
            style={{ width: 24, height: 24 }}
            title="新建终端标签"
            onClick={addTab}
          >
            <Plus size={13} />
          </button>
        </div>

        <div className="k-term-acts">
          <button
            type="button"
            className="k-icon-btn"
            style={{ width: 24, height: 24 }}
            title="清屏"
            onClick={() => {
              if (activeTab) clearFnsRef.current.get(activeTab.id)?.();
            }}
          >
            <Trash2 size={12.5} />
          </button>
          <button
            type="button"
            className="k-icon-btn"
            style={{ width: 24, height: 24 }}
            title="重启当前终端"
            onClick={restartActive}
          >
            <RotateCw size={12.5} />
          </button>
          {onToggleDock && (
            <button
              type="button"
              className="k-icon-btn"
              style={{ width: 24, height: 24 }}
              title={docked === 'bottom' ? '切回右侧面板' : '停靠到底部'}
              onClick={onToggleDock}
            >
              {docked === 'bottom' ? <PanelRight size={13} /> : <PanelBottom size={13} />}
            </button>
          )}
          {docked === 'bottom' && onCloseDock && (
            <button
              type="button"
              className="k-icon-btn"
              style={{ width: 24, height: 24 }}
              title="关闭底部终端"
              onClick={onCloseDock}
            >
              <X size={13.5} />
            </button>
          )}
        </div>
      </div>

      {activeTab && (activeTab.status === 'error' || activeTab.status === 'exited') && (
        <div className="k-term-banner" data-tone={activeTab.status === 'error' ? 'danger' : 'info'}>
          <AlertCircle size={13} />
          <span>{activeTab.errorMessage || '终端会话已结束'}</span>
          <button type="button" className="k-pill-btn" style={{ height: 22, fontSize: 11.5 }} onClick={restartActive}>
            <RotateCw size={11} /> 重新连接
          </button>
        </div>
      )}

      <div className="k-term-stage">
        {tabs.map((t) => (
          <TerminalInstance
            key={`${t.id}-${t.restartKey}`}
            tab={t}
            active={t.id === activeTab?.id}
            projectPath={projectPath}
            isDark={isDark}
            onStatusChange={(s, err) => updateTabStatus(t.id, s, err)}
            onRegisterClear={(fn) => {
              if (fn) clearFnsRef.current.set(t.id, fn);
              else clearFnsRef.current.delete(t.id);
            }}
          />
        ))}
      </div>
    </div>
  );
}
