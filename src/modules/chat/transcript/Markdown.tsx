import React, { createContext, memo, useContext, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, FileCode2, FileText, Folder, Maximize2, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import type { Nodes, Root } from 'mdast';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTranslation } from 'react-i18next';

import { MermaidDiagram } from '@/modules/code-editor';
import { HtmlArtifactPreview } from '@/modules/chat/transcript/HtmlArtifactPreview';
import { MarkdownImage } from '@/modules/chat/transcript/MarkdownImage';
import { normalizeInlineCodeFences } from '@/modules/chat/utils/chatFormatting';
import { normalizeLatexDelimiters } from '@/modules/chat/utils/latexDelimiters';
import { copyTextToClipboard, downloadBlob } from '@/shared/utils';
import { SyntaxHighlighter } from '@/shared/syntaxHighlighter';
import { usePaletteOps } from '@/modules/command-palette';
import { buildSyntaxTheme } from '@/modules/chat/utils/syntaxHighlightTheme';
import type { PrismStyleSheet } from '@/modules/chat/utils/syntaxHighlightTheme';
import { isQuoteAttribution, parseQuoteSourceHref } from '@/modules/chat/utils/quoteReply';
import type { QuoteReference } from '@/shared/types';

type MarkdownProps = {
  children: React.ReactNode;
  className?: string;
  /** Render single newlines as hard line breaks (for user-typed messages). */
  breaks?: boolean;
  /** True while rendering the still-streaming tail so live HTML/SVG iframes wait for closure. */
  streaming?: boolean;
  /**
   * Makes each blockquote a link to the reply it quotes. Given only for the
   * user's own turns, where a blockquote is a quote they took from the
   * transcript; a blockquote the model wrote has no source to go to.
   */
  onQuoteClick?: (reference: QuoteReference) => void;
};

/** Marks a link to a session, carrying the id of the session it names. */
const QUOTE_SOURCE_SESSION_ATTRIBUTE = 'data-quote-source-session';

/**
 * What inside a quote answers a click or a key press itself — a code block's
 * Copy button, a link — and so must not also open the quote's source.
 */
const NESTED_CONTROL_SELECTOR = 'a, button, input, select, textarea, summary, [role="button"]';

// The text of a rendered node with its line structure kept: `textContent`
// alone would run the lines of a quote together at every <br>.
const readRenderedText = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeName === 'BR') {
    return '\n';
  }
  return Array.from(node.childNodes, readRenderedText).join('');
};

// The link in a quote's attribution line, or null for a quote with none. The
// attribution is the quote's last block and holds that link alone; a
// session link anywhere else came with the quoted text (the markdown of one,
// selected from a code block) and says nothing about where the quote is from.
const findAttributionLink = (blockquote: HTMLElement): Element | null => {
  const lastBlock = blockquote.lastElementChild;
  const link = lastBlock?.childElementCount === 1 ? lastBlock.firstElementChild : null;
  if (!lastBlock || !link?.hasAttribute(QUOTE_SOURCE_SESSION_ATTRIBUTE)) {
    return null;
  }
  return isQuoteAttribution(lastBlock.textContent ?? '', link.textContent ?? '') ? link : null;
};

// What a rendered quote quotes, and from where. The attribution line names the
// source session but is not itself something the agent said, so the block
// holding it is left out of the quoted text.
const readQuoteReference = (blockquote: HTMLElement): QuoteReference => {
  const sourceLink = findAttributionLink(blockquote);
  const attributionBlock = sourceLink?.parentElement ?? null;

  // One line per rendered line: a <br> is followed by the source's own
  // newline as text, which would otherwise count as a second break.
  const quote = Array.from(blockquote.children)
    .filter((block) => block !== attributionBlock)
    .flatMap((block) => readRenderedText(block).split('\n'))
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

  return {
    quote,
    sessionId: sourceLink?.getAttribute(QUOTE_SOURCE_SESSION_ATTRIBUTE) ?? null,
  };
};

// Links to the wider web (or in-page anchors) keep normal browser navigation;
// everything else is treated as a workspace file reference.
const isExternalHref = (href?: string): boolean =>
  !!href && (/^(https?:|mailto:|tel:|data:)/i.test(href) || href.startsWith('#'));

// Read the trailing `:line` / `:line:col` suffix so the editor can reveal it.
// Both this and stripLineSuffix are anchored at the end, so callers pass an
// already-trimmed reference.
const lineFromRef = (value: string): number | null => {
  const match = value.match(/:(\d+)(?::\d+)?$/);
  return match ? Number(match[1]) : null;
};

// Strip a trailing `:line` / `:line:col` suffix (e.g. `src/foo.ts:130`).
const stripLineSuffix = (value: string): string => value.replace(/:\d+(?::\d+)?$/, '');

// Markdown hrefs are URLs, while the editor needs a filesystem path. Decode
// once at this boundary; repeated decoding would rename literal `%20` files.
const decodeFileHref = (value: string): string => {
  // Match one UTF-8 character at a time so a literal percent or an invalid
  // byte sequence cannot prevent valid escapes elsewhere from decoding.
  return value.replace(
    /%(?:[0-7][\da-f]|[cd][\da-f]%[89ab][\da-f]|e[\da-f](?:%[89ab][\da-f]){2}|f[0-4](?:%[89ab][\da-f]){3})/gi,
    (encodedCharacter) => {
      try {
        return decodeURIComponent(encodedCharacter);
      } catch {
        // Preserve invalid UTF-8 (including overlong or surrogate encodings).
        return encodedCharacter;
      }
    },
  );
};

// A usable file path contains a separator or a filename with an extension.
const looksLikeFilePath = (value?: string): value is string => {
  if (!value) {
    return false;
  }
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || cleaned === '#') {
    return false;
  }
  return /[\\/]/.test(cleaned) || /\.[a-z0-9]+$/i.test(cleaned);
};

// Extract plain text from link children so a reference rendered only as link
// text (e.g. `[src/foo.ts]()` with an empty href) can still be opened.
const childrenToText = (children: React.ReactNode): string => {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenToText).join('');
  }
  if (React.isValidElement(children)) {
    return childrenToText((children.props as { children?: React.ReactNode }).children);
  }
  return '';
};

// The only delimiter `remark-math` recognizes with `singleDollarTextMath` off.
// `\(…\)` and `\[…\]` are already rewritten to `$$` by normalizeLatexDelimiters,
// so this one probe covers both notations.
const MATH_DELIMITER = /\$\$/;

const EMPTY_PLUGINS: never[] = [];

// Only parser-recognized, attribute-free HTML breaks inside table cells are safe
// to promote. Text, escaped tags and code nodes keep react-markdown's defaults.
const remarkTableBreaks = () => (tree: Root) => {
  const visit = (node: Nodes, inTableCell = false) => {
    if (!('children' in node)) return;
    const insideCell = inTableCell || node.type === 'tableCell';
    node.children.forEach((child, index) => {
      if (insideCell && child.type === 'html' && /^<br\s*\/?>$/i.test(child.value)) {
        node.children[index] = { type: 'break' };
      } else {
        visit(child, insideCell);
      }
    });
  };
  visit(tree);
};

type SourceLinkedQuoteProps = {
  children?: React.ReactNode;
  onQuoteClick: (reference: QuoteReference) => void;
};

// A blockquote in one of the user's own turns: a quote taken from the
// transcript, which leads back to the reply it came from when activated.
const SourceLinkedQuote = ({ children, onQuoteClick }: SourceLinkedQuoteProps) => {
  const { t } = useTranslation('chat');

  const openQuoteSource = (
    event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
  ) => {
    // A quote inside a quote: the innermost one is the one clicked.
    event.stopPropagation();
    const quoteElement = event.currentTarget;
    const control = event.target instanceof Element ? event.target.closest(NESTED_CONTROL_SELECTOR) : null;
    // A control inside the quote keeps its own behaviour and nothing more: a
    // code block's Copy button copies without also leaving for the source.
    // Session links are the exception; in a quote they all lead to its source.
    if (control && quoteElement.contains(control) && !control.hasAttribute(QUOTE_SOURCE_SESSION_ATTRIBUTE)) {
      return;
    }
    // Dragging over the quote to select some of it ends in a click too.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && quoteElement.contains(selection.anchorNode)) {
      return;
    }
    event.preventDefault();
    onQuoteClick(readQuoteReference(quoteElement));
  };

  return (
    <blockquote
      role="link"
      tabIndex={0}
      title={t('quote.goToSource')}
      // Not `cursor-pointer`: on small screens the app makes everything with
      // that class unselectable, and the text of a quote is still text to copy.
      className="my-3 border-l-2 border-primary/50 pl-4 italic text-muted-foreground transition-colors [cursor:pointer] hover:border-primary hover:text-foreground focus-visible:border-primary focus-visible:text-foreground focus-visible:outline-none"
      onClick={openQuoteSource}
      onKeyDown={(event) => {
        // Only for the quote itself: a key pressed on a button or a link
        // inside it is that control's to act on.
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          openQuoteSource(event);
        }
      }}
    >
      {children}
    </blockquote>
  );
};

type CodeBlockProps = {
  node?: any;
  className?: string;
  children?: React.ReactNode;
  /** Set by the custom `pre` renderer: this code element is a fenced/indented block. */
  forceBlock?: boolean;
  /** Suppresses interactive HTML/SVG iframe mounts while the enclosing block is still streaming. */
  suppressPreview?: boolean;
};

/** Tracks when rendering inside an `<a>` so inline code inside links stays non-interactive. */
const InsideLinkContext = createContext(false);

const KNOWN_INLINE_FILE_EXT = '(?:md|markdown|mdx|ts|tsx|js|jsx|mjs|cjs|json|ya?ml|toml|css|scss|less|html?|py|go|rs|java|kt|swift|dart|rb|sh|zsh|bash|sql|txt|xml|vue|svelte|c|cc|cpp|h|hpp|plist|gradle)';
const INLINE_PATH_WITH_SLASH_RE = new RegExp(`^(?:\\.{0,2}/|~/|/)?[^\\s<>'"()\\[\\]{};=*|?]+/[^\\s<>'"()\\[\\]{};=*|?]+\\.${KNOWN_INLINE_FILE_EXT}(?::\\d+(?::\\d+)?)?$`, 'i');
const INLINE_BARE_MARKDOWN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:md|markdown|mdx)(?::\d+(?::\d+)?)?$/i;

function parseInlineFileChip(raw: string): { path: string; line: number | null; isMarkdown: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 260 || /^(?:https?:|mailto:|tel:|\/\/|#|-|@)/i.test(trimmed)) {
    return null;
  }
  if (!INLINE_PATH_WITH_SLASH_RE.test(trimmed) && !INLINE_BARE_MARKDOWN_RE.test(trimmed)) {
    return null;
  }
  const line = lineFromRef(trimmed);
  const path = stripLineSuffix(trimmed);
  const isMarkdown = /\.(?:md|markdown|mdx)$/i.test(path);
  return { path, line, isMarkdown };
}

function serializeTableAsMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.rows).map((row) =>
    Array.from(row.cells).map((cell) =>
      (cell.textContent ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim(),
    ),
  );
  if (rows.length === 0) {
    return '';
  }
  const [header, ...body] = rows;
  const divider = header.map(() => '---');
  return [
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function serializeTableAsCsv(table: HTMLTableElement): string {
  const escapeCell = (value: string) => {
    const clean = value.replace(/\s+/g, ' ').trim();
    return /[",\n]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
  };
  return Array.from(table.rows)
    .map((row) => Array.from(row.cells).map((cell) => escapeCell(cell.textContent ?? '')).join(','))
    .join('\n');
}

function MarkdownTable({ children }: { children?: React.ReactNode }) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  // Tracks temporary "Copied" confirmation state on the table Copy Markdown button.
  const [copied, setCopied] = useState(false);
  // Controls whether the wide-table fullscreen dialog is open.
  const [expanded, setExpanded] = useState(false);

  const handleCopyMarkdown = () => {
    if (!tableRef.current) return;
    const md = serializeTableAsMarkdown(tableRef.current);
    if (!md) return;
    void copyTextToClipboard(md).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    });
  };

  const handleDownloadCsv = () => {
    if (!tableRef.current) return;
    const csv = serializeTableAsCsv(tableRef.current);
    if (!csv) return;
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'table.csv');
  };

  return (
    <div className="group/table relative my-3.5 min-w-0 max-w-full">
      <div className="pointer-events-none absolute -top-2 right-0 z-10 flex items-center gap-0.5 rounded-md border border-border/70 bg-popover/95 p-0.5 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/table:pointer-events-auto group-hover/table:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
        <button
          type="button"
          onClick={handleCopyMarkdown}
          title={copied ? '已复制 Markdown' : '复制表格 Markdown'}
          aria-label={copied ? '已复制 Markdown' : '复制表格 Markdown'}
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={handleDownloadCsv}
          title="导出 CSV"
          aria-label="导出 CSV"
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          title="放大查看表格"
          aria-label="放大查看表格"
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-w-0 max-w-full overflow-x-auto">
        {/* Editorial hairline table matching Kettu's borderless horizontal rhythm. */}
        <table
          ref={tableRef}
          className="my-0 w-full table-auto border-collapse text-[length:calc(var(--airhelm-chat-font-size,14px)-0.5px)] leading-[1.6] [&_code]:[overflow-wrap:anywhere]"
        >
          {children}
        </table>
      </div>

      {expanded && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="表格详情"
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-sm font-medium text-foreground">表格视图</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyMarkdown}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? '已复制' : '复制 Markdown'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>导出 CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="关闭表格视图"
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-5">
              <table className="w-full table-auto border-collapse text-sm leading-[1.6]">
                {children}
              </table>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// `node` is destructured out so react-markdown's hast node never reaches the DOM.
const CodeBlock = ({ node: _node, className, children, forceBlock, suppressPreview, ...props }: CodeBlockProps) => {
  const { t } = useTranslation('chat');
  const insideLink = useContext(InsideLinkContext);
  const { openFileInEditor } = usePaletteOps();
  const [copied, setCopied] = useState(false);
  // Fenced blocks carry a trailing newline in the tree; trim it so the
  // highlighter doesn't render an empty final line.
  const raw = (Array.isArray(children) ? children.join('') : String(children ?? '')).replace(/\n$/, '');
  // react-markdown v9+ dropped the `inline` prop: block code is whatever the
  // `pre` renderer hands us (forceBlock). Multiline is kept as a safety net.
  const shouldInline = !forceBlock && !/[\r\n]/.test(raw);

  if (shouldInline) {
    const fileChip = !insideLink ? parseInlineFileChip(raw) : null;
    if (fileChip) {
      return (
        <button
          type="button"
          onClick={() => openFileInEditor(fileChip.path, fileChip.line)}
          title={fileChip.line ? `在当前窗口打开 ${fileChip.path}:${fileChip.line}` : `在当前窗口打开 ${fileChip.path}`}
          className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] bg-black/[0.045] px-1.5 py-[0.06em] align-baseline text-[0.86em] font-medium text-foreground/90 transition-colors hover:bg-black/[0.08] hover:text-foreground dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
        >
          {fileChip.isMarkdown ? (
            <FileText className="h-3 w-3 shrink-0 text-sky-500/85" aria-hidden="true" />
          ) : (
            <FileCode2 className="h-3 w-3 shrink-0 text-sky-500/85" aria-hidden="true" />
          )}
          <code className={`font-mono font-normal text-inherit ${className || ''}`} {...props}>
            {children}
          </code>
        </button>
      );
    }

    return (
      <code
        className={`whitespace-pre-wrap break-words rounded-[5px] bg-[rgba(242,88,27,0.09)] px-[0.42em] py-[0.1em] font-mono text-[0.86em] font-normal text-[#a8431c] dark:bg-[rgba(255,106,43,0.16)] dark:text-[#f2a27c] ${className || ''
          }`}
        {...props}
      >
        {children}
      </code>
    );
  }

  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : 'text';
  const languageLabel = language.charAt(0).toUpperCase() + language.slice(1);

  if (language === 'mermaid') {
    return <MermaidDiagram code={raw} />;
  }

  const normalizedLang = language.toLowerCase();
  const isRenderableSvg = normalizedLang === 'svg' && /<svg[\s>]/i.test(raw);
  const isRenderableHtml =
    (normalizedLang === 'html' || normalizedLang === 'htm')
    && /<!doctype|<html|<body|<div|<section|<main|<svg|<canvas|<style|<script|<table|<form|<h[1-6]|<p[\s>]/i.test(raw);

  const codePanel = (
    <div className="group my-3 overflow-hidden rounded-[10px] bg-[#f5f5f7] ring-1 ring-inset ring-black/[0.06] dark:bg-[#1b1b1f] dark:ring-white/[0.08]">
      {/* Label row shares the block's background — no divider, ChatGPT-style */}
      <div className="flex items-center justify-between px-4 pt-2">
        <span className="select-none text-xs text-muted-foreground">{languageLabel}</span>
        <button
          type="button"
          onClick={() =>
            copyTextToClipboard(raw).then((success) => {
              if (success) {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }
            })
          }
          className={`rounded-md p-1 transition-opacity focus-visible:opacity-100 ${copied
            ? 'text-green-600 opacity-100 dark:text-green-500'
            : 'text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100'
            }`}
          title={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
          aria-label={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
        >
          {copied ? (
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path>
            </svg>
          )}
        </button>
      </div>

      <SyntaxHighlighter
        language={language}
        style={syntaxTheme.style}
        customStyle={{
          margin: 0,
          borderRadius: 0,
          fontSize: 'calc(var(--airhelm-chat-font-size, 14px) - 1.5px)',
          lineHeight: 1.65,
          padding: '0.5rem 1rem 0.9rem',
          // The container owns the background so the label row and code read as one panel.
          background: 'transparent',
        }}
        codeTagProps={{
          style: {
            fontFamily:
              '"JetBrains Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            background: 'transparent',
          },
        }}
      >
        {raw}
      </SyntaxHighlighter>
    </div>
  );

  if (!suppressPreview && isRenderableSvg) {
    return <HtmlArtifactPreview kind="svg" code={raw} codeView={codePanel} />;
  }
  if (!suppressPreview && isRenderableHtml) {
    return <HtmlArtifactPreview kind="html" code={raw} codeView={codePanel} />;
  }
  return codePanel;
};

/**
 * One style object for both themes: switching between the two Prism objects
 * re-tokenized every mounted code block, so the theme-dependent values are CSS
 * variables and the toggle is a style recalculation instead.
 */
const syntaxTheme = buildSyntaxTheme(oneLight as PrismStyleSheet, oneDark as PrismStyleSheet);

// The `:root`/`.dark` declarations backing syntaxTheme.style. Injected once
// because the values are derived from the Prism theme objects at runtime and so
// cannot live in index.css. ThemeContext toggles `.dark` on <html>, which is
// what repaints the tokens.
const SYNTAX_THEME_STYLE_ELEMENT_ID = 'cc-syntax-theme';
if (!document.getElementById(SYNTAX_THEME_STYLE_ELEMENT_ID)) {
  const styleElement = document.createElement('style');
  styleElement.id = SYNTAX_THEME_STYLE_ELEMENT_ID;
  styleElement.textContent = syntaxTheme.css;
  document.head.appendChild(styleElement);
}

type MarkdownTableCellProps = {
  children?: React.ReactNode;
  align?: 'left' | 'center' | 'right';
  style?: React.CSSProperties;
};

const markdownComponents = {
  code: CodeBlock,
  // Workspace image paths are fetched through the authenticated files route;
  // a bare <img src> would resolve against the web origin and 404.
  img: MarkdownImage,
  // Fenced/indented code arrives as <pre><code>. Re-render the child CodeBlock
  // with `forceBlock` so it always gets the block treatment (react-markdown v9+
  // no longer passes an `inline` flag), and skip the outer <pre> so Tailwind
  // Typography doesn't wrap the highlighter in a second dark shell.
  pre: ({ children }: { children?: React.ReactNode }) => {
    const child = Array.isArray(children) ? children.find(React.isValidElement) : children;
    if (React.isValidElement(child) && child.type === CodeBlock) {
      return <CodeBlock {...(child.props as CodeBlockProps)} forceBlock />;
    }
    return <>{children}</>;
  },
  blockquote: ({ children }: { children?: React.ReactNode }) => (
    <blockquote className="my-3 border-l-2 border-black/15 pl-3.5 text-muted-foreground dark:border-white/20">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-5 border-t border-black/[0.07] dark:border-white/[0.09]" />,
  h1: ({ children }: { children?: React.ReactNode }) => (
    <h1 className="mb-2 mt-5 text-[1.18em] font-semibold leading-[1.35] tracking-[-0.015em] text-foreground first:mt-0">{children}</h1>
  ),
  h2: ({ children }: { children?: React.ReactNode }) => (
    <h2 className="mb-2 mt-5 text-[1.06em] font-semibold leading-[1.4] tracking-[-0.012em] text-foreground first:mt-0">{children}</h2>
  ),
  h3: ({ children }: { children?: React.ReactNode }) => (
    <h3 className="mb-1.5 mt-4 text-[1em] font-semibold leading-[1.45] tracking-[-0.008em] text-foreground first:mt-0">{children}</h3>
  ),
  strong: ({ children }: { children?: React.ReactNode }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  p: ({ children }: { children?: React.ReactNode }) => <div className="mb-2.5 leading-[1.68] text-foreground/90 last:mb-0">{children}</div>,
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="mb-3 list-outside list-disc space-y-1.5 pl-5 leading-[1.68] text-foreground/90 marker:text-foreground/35 last:mb-0">{children}</ul>
  ),
  ol: ({ children }: { children?: React.ReactNode }) => (
    <ol className="mb-3 list-outside list-decimal space-y-1.5 pl-5 leading-[1.68] text-foreground/90 marker:text-foreground/45 last:mb-0">{children}</ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => <li className="[&>div:last-child]:mb-0 [&>div]:mb-1">{children}</li>,
  table: ({ children }: { children?: React.ReactNode }) => <MarkdownTable>{children}</MarkdownTable>,
  thead: ({ children }: { children?: React.ReactNode }) => <thead>{children}</thead>,
  tr: ({ children }: { children?: React.ReactNode }) => (
    <tr className="transition-colors hover:bg-black/[0.015] dark:hover:bg-white/[0.02] [&:last-child>td]:border-b-0">{children}</tr>
  ),
  th: ({ children, align, style }: MarkdownTableCellProps) => (
    <th style={{ ...style, textAlign: align || style?.textAlign }} className="min-w-28 border-b border-black/[0.09] py-2 pr-4 text-left text-[0.86em] font-medium text-muted-foreground/85 first:pl-0 dark:border-white/[0.10] [overflow-wrap:anywhere]">{children}</th>
  ),
  td: ({ children, align, style }: MarkdownTableCellProps) => (
    <td style={{ ...style, textAlign: align || style?.textAlign }} className="min-w-28 border-b border-black/[0.06] py-2.5 pr-4 align-top text-foreground/80 first:pl-0 first:font-medium first:text-foreground dark:border-white/[0.08] [overflow-wrap:anywhere]">{children}</td>
  ),
};

/**
 * Used by chat's MessageComponent, ToolErrorDisplay and MarkdownContent to
 * render model-authored markdown with this module's shared prose styling,
 * code highlighting and table rules.
 */
function MarkdownBodyRenderer({ children, breaks = false, streaming = false, onQuoteClick }: Omit<MarkdownProps, 'className'>) {
  const content = useMemo(
    // The LaTeX pass runs second because it reads the code spans the fence pass
    // normalizes, and must leave the LaTeX inside them literal.
    () => normalizeLatexDelimiters(normalizeInlineCodeFences(String(children ?? ''))),
    [children],
  );
  // Math support costs a remark tree pass plus a full KaTeX walk on every
  // render, and almost no assistant message contains math. Only wire the two
  // plugins up when the text has a delimiter they could act on.
  const hasMath = useMemo(() => MATH_DELIMITER.test(content), [content]);
  const remarkPlugins = useMemo(
    () => {
      const plugins: unknown[] = [remarkGfm, remarkTableBreaks];
      if (hasMath) {
        plugins.push([remarkMath, { singleDollarTextMath: false }]);
      }
      if (breaks) {
        plugins.push(remarkBreaks);
      }
      return plugins as any;
    },
    [breaks, hasMath],
  );
  const rehypePlugins = useMemo(() => (hasMath ? [rehypeKatex] : EMPTY_PLUGINS), [hasMath]);
  const { openFileInEditor, openDirectory } = usePaletteOps();

  const components = useMemo(
    () => ({
      ...markdownComponents,
      ...(streaming ? {
        pre: ({ children: preChildren }: { children?: React.ReactNode }) => {
          const child = Array.isArray(preChildren) ? preChildren.find(React.isValidElement) : preChildren;
          if (React.isValidElement(child) && child.type === CodeBlock) {
            return <CodeBlock {...(child.props as CodeBlockProps)} forceBlock suppressPreview />;
          }
          return <>{preChildren}</>;
        },
      } : {}),
      ...(onQuoteClick ? {
        blockquote: ({ children: quoteChildren }: { children?: React.ReactNode }) => (
          <SourceLinkedQuote onQuoteClick={onQuoteClick}>{quoteChildren}</SourceLinkedQuote>
        ),
      } : {}),
      a: ({ href, children: linkChildren }: { href?: string; children?: React.ReactNode }) => {
        // A quote's attribution link names a session, not a file. Checked
        // first because `/session/<id>` would otherwise pass for a path.
        const quoteSourceSessionId = onQuoteClick ? parseQuoteSourceHref(href) : null;
        if (onQuoteClick && quoteSourceSessionId) {
          return (
            <a
              href={href}
              {...{ [QUOTE_SOURCE_SESSION_ATTRIBUTE]: quoteSourceSessionId }}
              className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
              onClick={(event) => {
                event.preventDefault();
                // Inside a quote the click carries on up to the blockquote,
                // which opens the session at the quoted reply. On its own
                // there is no reply to find, only the session to open.
                if (!event.currentTarget.closest('blockquote')) {
                  onQuoteClick({ quote: '', sessionId: quoteSourceSessionId });
                }
              }}
            >
              {linkChildren}
            </a>
          );
        }

        // Prefer the href when it is a real path; otherwise fall back to the
        // link text, since models often emit `[src/foo.ts]()` with an empty href.
        const linkText = childrenToText(linkChildren);
        // Classify a decoded copy, retaining the original for line metadata.
        const fileRef = looksLikeFilePath(href && decodeFileHref(href))
          ? href
          : looksLikeFilePath(linkText) ? linkText : undefined;

        if (fileRef && !isExternalHref(href)) {
          const reference = fileRef.trim();
          const strippedPath = stripLineSuffix(reference);
          const isMediaFileRef = /\.(?:png|jpe?g|webp|gif|bmp|svg|avif|mp4|m4v|webm|mov|mkv|ogv|mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/i.test(strippedPath);
          if (isMediaFileRef) {
            return <MarkdownImage src={href || reference} alt={linkText || strippedPath} />;
          }
          const isDirectoryRef = strippedPath.endsWith('/');
          const isMarkdownRef = /\.(?:md|markdown|mdx)$/i.test(strippedPath);
          return (
            <InsideLinkContext.Provider value>
              <a
                href={href || fileRef}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-1 py-0.5 align-baseline font-medium text-foreground/90 transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08] [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit"
                onClick={(event) => {
                  event.preventDefault();
                  // Normalized once for every branch below: the href arrives
                  // trimmed from the parser, but the link-text fallback keeps a
                  // trailing space (``[`src/foo.ts:12` ]()``), and that space
                  // defeats the `$`-anchored suffix strip.
                  const reference = fileRef.trim();
                  // Strip line metadata before decoding so an encoded colon in
                  // a filename is not mistaken for a line suffix. Link text is
                  // already literal text and must not be URL-decoded.
                  const path = stripLineSuffix(reference);
                  const filePath = href === fileRef ? decodeFileHref(path) : path;
                  if (filePath.endsWith('/')) {
                    openDirectory(filePath);
                    return;
                  }
                  openFileInEditor(filePath, lineFromRef(reference));
                }}
              >
                {isDirectoryRef ? (
                  <Folder className="h-3.5 w-3.5 flex-shrink-0 text-sky-500/85" aria-hidden />
                ) : isMarkdownRef ? (
                  <FileText className="h-3.5 w-3.5 flex-shrink-0 text-sky-500/85" aria-hidden />
                ) : (
                  <FileCode2 className="h-3.5 w-3.5 flex-shrink-0 text-sky-500/85" aria-hidden />
                )}
                <span>{linkChildren}</span>
              </a>
            </InsideLinkContext.Provider>
          );
        }

        return (
          <InsideLinkContext.Provider value>
            <a
              href={href}
              className="text-blue-600 hover:underline dark:text-blue-400"
              target="_blank"
              rel="noopener noreferrer"
            >
              {linkChildren}
            </a>
          </InsideLinkContext.Provider>
        );
      },
    }),
    [openFileInEditor, openDirectory, onQuoteClick, streaming],
  );

  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components as any}>
      {content}
    </ReactMarkdown>
  );
}

/**
 * Markdown blocks without the prose wrapper. Used by StreamingMarkdown so a
 * streamed reply's settled and pending halves render as siblings inside ONE
 * prose container — Tailwind Typography's `> :first-child`/`> :last-child`
 * margin rules are per-container, so two containers would zero the gap at the
 * seam and make it pop back when the boundary moves.
 *
 * Memoized so a re-render does not re-run remark, rehype, KaTeX and Prism over
 * text that has not changed.
 */
export const MarkdownBody = memo(MarkdownBodyRenderer);

/** Markdown in its own prose container. The form every non-streaming caller uses. */
export const Markdown = memo(function Markdown({ children, className, breaks, onQuoteClick }: MarkdownProps) {
  return (
    <div className={className}>
      <MarkdownBody breaks={breaks} onQuoteClick={onQuoteClick}>{children}</MarkdownBody>
    </div>
  );
});
