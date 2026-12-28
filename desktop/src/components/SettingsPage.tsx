import { Check, Copy, Loader2, QrCode, RefreshCw, Smartphone, Wifi, WifiOff } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';

import { bridgeApi } from '@desktop/lib/bridgeApi';
import {
  DARK_PALETTES,
  LIGHT_PALETTES,
  TEXT_SIZE_OPTIONS,
  ZOOM_OPTIONS,
  resolveDarkMode,
  type ThemePaletteMeta,
} from '@desktop/lib/prefs';
import type {
  ConversationWidth,
  DarkPaletteId,
  DesktopPrefs,
  LightPaletteId,
  ProviderUsageSummary,
  RelayPairingSession,
  RelayStatus,
  SettingsSectionId,
  SoundMode,
  TextSizePreset,
  ThemeMode,
} from '@desktop/lib/types';

function ThemePaletteCard({
  palette,
  active,
  onSelect,
}: {
  palette: ThemePaletteMeta;
  active: boolean;
  onSelect: () => void;
}) {
  const { preview } = palette;
  return (
    <button
      type="button"
      className="k-theme-card"
      data-active={active ? 'true' : undefined}
      title={`${palette.name} (${palette.tag}) — ${palette.desc}`}
      onClick={onSelect}
    >
      <div className="k-theme-preview" style={{ background: preview.app }}>
        <div className="k-theme-preview__side" style={{ background: preview.sidebar }}>
          <div className="k-theme-preview__dots">
            <i style={{ background: '#ff5f57' }} />
            <i style={{ background: '#febc2e' }} />
            <i style={{ background: '#28c840' }} />
          </div>
          <div className="k-theme-preview__bar" style={{ background: preview.ink, width: '85%' }} />
          <div className="k-theme-preview__bar" style={{ background: preview.accent, width: '68%', opacity: 0.65 }} />
          <div className="k-theme-preview__bar" style={{ background: preview.ink, width: '74%' }} />
        </div>
        <div className="k-theme-preview__main">
          <div className="k-theme-preview__msgs">
            <div className="k-theme-preview__user" style={{ background: preview.bubble }} />
            <div className="k-theme-preview__bot">
              <i className="k-theme-preview__bot-dot" style={{ background: preview.fox }} />
              <div className="k-theme-preview__bot-line" style={{ background: preview.ink }} />
            </div>
          </div>
          <div className="k-theme-preview__composer" style={{ background: preview.surface }}>
            <div className="k-theme-preview__bar" style={{ background: preview.ink, width: '48%' }} />
            <div className="k-theme-preview__send" style={{ background: preview.accent }} />
          </div>
        </div>
      </div>

      <div className="k-theme-card__head">
        <span className="k-theme-card__name">{palette.name}</span>
        {active && (
          <span className="k-theme-card__check">
            <Check size={10.5} strokeWidth={2.8} />
          </span>
        )}
      </div>
      <span className="k-theme-card__tag">{palette.tag}</span>
    </button>
  );
}

export function UsageView() {
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<ProviderUsageSummary[]>([]);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await bridgeApi.getUsageSummary();
      setProviders(res.providers ?? []);
      setCheckedAt(res.checkedAt ?? null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="k-page">
      <div className="k-page__inner">
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h1 className="k-page__title">用量与配额</h1>
            <p className="k-page__sub">
              {checkedAt ? `最近检查：${new Date(checkedAt).toLocaleTimeString()}` : '各 AI 编程代理的滚动窗口额度估算'}
            </p>
          </div>
          <button type="button" className="k-btn k-btn--outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'k-spin' : undefined} />
            <span>刷新</span>
          </button>
        </div>

        {loading && providers.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--faint)', padding: '32px 0' }}>
            <Loader2 size={15} className="k-spin" />
            <span>正在读取用量…</span>
          </div>
        ) : providers.length === 0 ? (
          <div className="k-card" style={{ padding: 24, textAlign: 'center', color: 'var(--faint)' }}>
            暂无可展示的模型用量数据
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {providers.map((p) => (
              <div key={p.provider} className="k-card" style={{ padding: 16 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 12 }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>{p.displayName}</span>
                  {p.planLabel && <span style={{ fontSize: 12, color: 'var(--faint)' }}>{p.planLabel}</span>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {p.windows.map((w) => {
                    const pct = Math.min(100, Math.max(0, Math.round(w.usedPercent)));
                    return (
                      <div key={w.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                          <span style={{ color: 'var(--row)' }}>{w.label}</span>
                          <span style={{ fontVariantNumeric: 'tabular-nums', color: pct >= 85 ? 'var(--fox)' : 'var(--muted)' }}>
                            已用 {pct}%
                          </span>
                        </div>
                        <div className="k-bar-track">
                          <div
                            className="k-bar-fill"
                            data-high={pct >= 85 ? 'true' : undefined}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PhonePairingSection() {
  const [relayStatus, setRelayStatus] = useState<RelayStatus | null>(null);
  const [pairing, setPairing] = useState<RelayPairingSession | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<'lan' | 'relay' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generatePairing = useCallback(async (mode: 'lan' | 'relay') => {
    setBusyMode(mode);
    setError(null);
    try {
      const session = await bridgeApi.startRelayPairing(mode);
      const renderedQr =
        session.qrDataUrl ||
        (session.pairUri
          ? await QRCode.toDataURL(session.pairUri, {
              width: 320,
              margin: 1,
              color: { dark: '#111827', light: '#ffffff' },
            })
          : null);
      if (!renderedQr) {
        throw new Error('后端未返回有效的配对二维码数据');
      }
      setPairing(session);
      setQrDataUrl(renderedQr);
      try {
        setRelayStatus(await bridgeApi.getRelayStatus());
      } catch {
        // Keep last known relay status if refresh fails.
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || '生成配对二维码失败');
    } finally {
      setBusyMode(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let initialMode: 'lan' | 'relay' = 'lan';
      try {
        const status = await bridgeApi.getRelayStatus();
        if (cancelled) return;
        setRelayStatus(status);
        if (status.active) {
          initialMode = 'relay';
        }
      } catch {
        // Ignore initial status error and try LAN pairing directly.
      }
      if (!cancelled) {
        await generatePairing(initialMode);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [generatePairing]);

  const stop = async () => {
    setBusyMode('stop');
    setError(null);
    try {
      const nextStatus = await bridgeApi.stopRelay();
      setRelayStatus(nextStatus);
      if (pairing?.mode === 'relay') {
        await generatePairing('lan');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || '关闭中继隧道失败');
    } finally {
      setBusyMode(null);
    }
  };

  const copyPairUri = async () => {
    if (!pairing?.pairUri) return;
    try {
      await navigator.clipboard.writeText(pairing.pairUri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard permission errors.
    }
  };

  const busy = busyMode !== null;
  const relayActive = Boolean(relayStatus?.active || pairing?.relayActive);
  const currentMode = pairing?.mode ?? (relayActive ? 'relay' : 'lan');
  const displayUrl =
    pairing?.serverUrl ||
    (relayActive ? relayStatus?.publicUrl : relayStatus?.lanUrl) ||
    '默认仅本机回环访问，需要手机远程时按需开启';
  const statusTitle = relayActive
    ? '远程加密中继已开启'
    : pairing
      ? '局域网直连配对就绪'
      : '当前未开启手机配对';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 className="k-page__title">手机扫码配对</h1>
        <p className="k-page__sub">使用 Airhelm iOS 客户端扫描下方二维码，通过局域网或端到端加密中继随时接管本机任务。</p>
      </div>

      <div className="k-card" style={{ padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Smartphone size={18} style={{ color: 'var(--muted)' }} />
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>{statusTitle}</div>
              <div style={{ fontSize: 12, color: 'var(--faint)' }}>{displayUrl}</div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`k-btn ${currentMode === 'lan' ? 'k-btn--primary' : 'k-btn--outline'}`}
              disabled={busy}
              onClick={() => void generatePairing('lan')}
            >
              {busyMode === 'lan' ? <Loader2 size={13} className="k-spin" /> : <Wifi size={13} />} 局域网扫码
            </button>
            <button
              type="button"
              className={`k-btn ${currentMode === 'relay' ? 'k-btn--primary' : 'k-btn--outline'}`}
              disabled={busy}
              onClick={() => void generatePairing('relay')}
            >
              {busyMode === 'relay' ? <Loader2 size={13} className="k-spin" /> : <QrCode size={13} />} 远程加密中继
            </button>
            {relayActive && (
              <button type="button" className="k-btn k-btn--danger" disabled={busy} onClick={() => void stop()}>
                {busyMode === 'stop' ? <Loader2 size={13} className="k-spin" /> : <WifiOff size={13} />} 关闭中继
              </button>
            )}
          </div>
        </div>

        {error && (
          <div
            style={{
              marginTop: 14,
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--danger-soft)',
              color: 'var(--danger)',
              fontSize: 12.5,
              lineHeight: 1.5,
            }}
          >
            {error}
          </div>
        )}

        {busy && !qrDataUrl && (
          <div
            style={{
              marginTop: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '32px 0',
              color: 'var(--muted)',
              fontSize: 13,
            }}
          >
            <Loader2 size={16} className="k-spin" />
            <span>{busyMode === 'relay' ? '正在建立远程加密中继隧道...' : '正在生成配对二维码...'}</span>
          </div>
        )}

        {qrDataUrl && (
          <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <img
              src={qrDataUrl}
              alt="Airhelm 配对二维码"
              style={{
                width: 208,
                height: 208,
                borderRadius: 12,
                padding: 10,
                background: '#fff',
                boxShadow: 'var(--card-shadow)',
                imageRendering: 'pixelated',
              }}
            />
            <span style={{ fontSize: 12, color: 'var(--faint)' }}>
              打开手机 Airhelm → 扫电脑二维码一键配对 · AES-256-GCM 端到端加密
            </span>
            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button
                type="button"
                className="k-btn k-btn--outline"
                disabled={busy}
                onClick={() => void generatePairing(currentMode)}
              >
                <RefreshCw size={12} /> 刷新二维码
              </button>
              <button
                type="button"
                className="k-btn k-btn--outline"
                disabled={!pairing?.pairUri}
                onClick={() => void copyPairUri()}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? '已复制链接' : '复制配对链接'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsPage({
  section,
  prefs,
  onUpdatePrefs,
}: {
  section: SettingsSectionId;
  prefs: DesktopPrefs;
  onUpdatePrefs: (patch: Partial<DesktopPrefs>) => void;
}) {
  if (section === 'usage') return <UsageView />;

  if (section === 'pairing') {
    return (
      <div className="k-page">
        <div className="k-page__inner">
          <PhonePairingSection />
        </div>
      </div>
    );
  }

  if (section === 'shortcuts') {
    const shortcuts = [
      { key: '⌘ K', desc: '打开命令面板，快速搜索对话、项目或切换设置' },
      { key: '⌘ N', desc: '新建一段对话' },
      { key: '⌘ B', desc: '收起 / 展开左侧边栏' },
      { key: '⌘ = / ⌘ - / ⌘ 0', desc: '整体放大 / 缩小 / 重置界面缩放' },
      { key: '⌘ ,', desc: '打开设置页面' },
      { key: '⌥ Space', desc: '全局唤起或隐藏 Airhelm 窗口' },
    ];
    return (
      <div className="k-page">
        <div className="k-page__inner">
          <div>
            <h1 className="k-page__title">快捷键与通用</h1>
            <p className="k-page__sub">专为 macOS 键盘流设计的桌面快捷键</p>
          </div>
          <div className="k-card">
            {shortcuts.map((s) => (
              <div key={s.key} className="k-setting-row">
                <span style={{ fontSize: 13, color: 'var(--row)' }}>{s.desc}</span>
                <kbd
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: 'var(--bg-subtle)',
                    boxShadow: 'inset 0 0 0 0.5px var(--line-strong)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11.5,
                    color: 'var(--ink)',
                  }}
                >
                  {s.key}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="k-page">
      <div className="k-page__inner">
        <div>
          <h1 className="k-page__title">外观与缩放</h1>
          <p className="k-page__sub">实时调节主题、整体界面缩放、正文文字大小与阅读宽度</p>
        </div>

        <section>
          <h2 className="k-section__title">主题外观</h2>
          <div className="k-card">
            <div className="k-setting-row">
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">颜色模式</span>
                <span className="k-setting-row__desc">
                  切换浅色、深色或自动跟随 macOS 系统外观（跟随系统时日间/夜间分别使用下方选中的浅色与深色方案）
                </span>
              </div>
              <div className="k-seg" style={{ width: 220 }}>
                {(
                  [
                    { v: 'light', l: '浅色' },
                    { v: 'dark', l: '深色' },
                    { v: 'system', l: '跟随系统' },
                  ] as Array<{ v: ThemeMode; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    className="k-seg__btn"
                    aria-pressed={prefs.theme === opt.v}
                    onClick={() => onUpdatePrefs({ theme: opt.v })}
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
            </div>

            <div className="k-setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2, paddingBottom: 0 }}>
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">深色配色方案（{DARK_PALETTES.length} 款）</span>
                <span className="k-setting-row__desc">
                  点击即可实时预览并生效，同步覆盖侧边栏、聊天区、代码块与内置终端（也可用 ⌘K 搜索主题名秒切）
                </span>
              </div>
            </div>
            <div className="k-theme-grid">
              {DARK_PALETTES.map((p) => {
                const isCurrentlyDark = resolveDarkMode(prefs.theme);
                return (
                  <ThemePaletteCard
                    key={p.id}
                    palette={p}
                    active={prefs.darkPalette === p.id && (isCurrentlyDark || prefs.theme === 'system')}
                    onSelect={() => {
                      onUpdatePrefs({
                        darkPalette: p.id as DarkPaletteId,
                        ...(prefs.theme === 'light' ? { theme: 'dark' } : {}),
                      });
                    }}
                  />
                );
              })}
            </div>

            <div
              className="k-setting-row"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2, paddingBottom: 0 }}
            >
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">浅色配色方案（{LIGHT_PALETTES.length} 款）</span>
                <span className="k-setting-row__desc">适配日间高亮度办公与护眼阅读</span>
              </div>
            </div>
            <div className="k-theme-grid">
              {LIGHT_PALETTES.map((p) => {
                const isCurrentlyDark = resolveDarkMode(prefs.theme);
                return (
                  <ThemePaletteCard
                    key={p.id}
                    palette={p}
                    active={prefs.lightPalette === p.id && (!isCurrentlyDark || prefs.theme === 'system')}
                    onSelect={() => {
                      onUpdatePrefs({
                        lightPalette: p.id as LightPaletteId,
                        ...(prefs.theme === 'dark' ? { theme: 'light' } : {}),
                      });
                    }}
                  />
                );
              })}
            </div>
          </div>
        </section>

        <section>
          <h2 className="k-section__title">缩放与文字大小</h2>
          <div className="k-card">
            <div className="k-setting-row">
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">界面缩放</span>
                <span className="k-setting-row__desc">
                  整体矢量缩放侧边栏、按钮、聊天与设置界面（支持 ⌘= / ⌘- / ⌘0）
                </span>
              </div>
              <select
                className="k-select"
                value={String(prefs.zoom)}
                onChange={(e) => onUpdatePrefs({ zoom: Number(e.target.value) })}
              >
                {ZOOM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="k-setting-row">
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">对话文字大小</span>
                <span className="k-setting-row__desc">单独调整聊天正文、Markdown 表格与输入框字号</span>
              </div>
              <div className="k-seg" style={{ width: 250 }}>
                {TEXT_SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className="k-seg__btn"
                    aria-pressed={prefs.textSize === opt.value}
                    onClick={() => onUpdatePrefs({ textSize: opt.value as TextSizePreset })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="k-setting-row">
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">对话阅读宽度</span>
                <span className="k-setting-row__desc">标准（740px）更易聚焦阅读，宽屏（960px）适合宽表格与长代码</span>
              </div>
              <div className="k-seg" style={{ width: 170 }}>
                {(
                  [
                    { v: 'standard', l: '标准' },
                    { v: 'wide', l: '宽屏' },
                  ] as Array<{ v: ConversationWidth; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    className="k-seg__btn"
                    aria-pressed={prefs.conversationWidth === opt.v}
                    onClick={() => onUpdatePrefs({ conversationWidth: opt.v })}
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section>
          <h2 className="k-section__title">提示音效</h2>
          <div className="k-card">
            <div className="k-setting-row">
              <div className="k-setting-row__info">
                <span className="k-setting-row__label">任务完成与审批提示音</span>
                <span className="k-setting-row__desc">当 AI 完成回复或等待你审批命令时播放轻柔提示音</span>
              </div>
              <div className="k-seg" style={{ width: 220 }}>
                {(
                  [
                    { v: 'background', l: '仅后台' },
                    { v: 'always', l: '总是' },
                    { v: 'off', l: '静音' },
                  ] as Array<{ v: SoundMode; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    className="k-seg__btn"
                    aria-pressed={prefs.soundMode === opt.v}
                    onClick={() => onUpdatePrefs({ soundMode: opt.v })}
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
