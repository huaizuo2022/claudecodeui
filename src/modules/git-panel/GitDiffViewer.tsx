import { useMemo } from 'react';

type GitDiffViewerProps = {
  diff: string | null;
  isMobile: boolean;
  wrapText: boolean;
};

const PREVIEW_CHARACTER_LIMIT = 200_000;
const PREVIEW_LINE_LIMIT = 1_500;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

type ParsedDiffRow = {
  kind: 'hunk' | 'add' | 'del' | 'context' | 'meta';
  oldLine: number | null;
  newLine: number | null;
  sign: string;
  text: string;
};

type ParsedDiffPreview = {
  rows: ParsedDiffRow[];
  isCharacterTruncated: boolean;
  isLineTruncated: boolean;
};

function parseUnifiedDiff(diff: string): ParsedDiffPreview {
  const isCharacterTruncated = diff.length > PREVIEW_CHARACTER_LIMIT;
  const previewText = isCharacterTruncated ? diff.slice(0, PREVIEW_CHARACTER_LIMIT) : diff;
  const rawLines = previewText.split('\n');
  const isLineTruncated = rawLines.length > PREVIEW_LINE_LIMIT;
  const lines = isLineTruncated ? rawLines.slice(0, PREVIEW_LINE_LIMIT) : rawLines;

  const hasAnyHunk = lines.some((line) => line.startsWith('@@'));
  const rows: ParsedDiffRow[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of lines) {
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      oldNum = Number.parseInt(hunkMatch[1], 10);
      newNum = Number.parseInt(hunkMatch[2], 10);
      rows.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        sign: '@@',
        text: line,
      });
      continue;
    }

    if (
      hasAnyHunk &&
      (line.startsWith('diff --git ') ||
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('new file mode ') ||
        line.startsWith('deleted file mode '))
    ) {
      continue;
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      rows.push({
        kind: 'add',
        oldLine: null,
        newLine: hasAnyHunk ? newNum : null,
        sign: '+',
        text: line.slice(1),
      });
      if (hasAnyHunk) newNum += 1;
      continue;
    }

    if (line.startsWith('-') && !line.startsWith('---')) {
      rows.push({
        kind: 'del',
        oldLine: hasAnyHunk ? oldNum : null,
        newLine: null,
        sign: '-',
        text: line.slice(1),
      });
      if (hasAnyHunk) oldNum += 1;
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      rows.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        sign: '',
        text: line,
      });
      continue;
    }

    if (hasAnyHunk && oldNum > 0 && newNum > 0) {
      rows.push({
        kind: 'context',
        oldLine: oldNum,
        newLine: newNum,
        sign: ' ',
        text: line.startsWith(' ') ? line.slice(1) : line,
      });
      oldNum += 1;
      newNum += 1;
      continue;
    }

    rows.push({
      kind: 'meta',
      oldLine: null,
      newLine: null,
      sign: '',
      text: line,
    });
  }

  return { rows, isCharacterTruncated, isLineTruncated };
}

/** Rendered by the git panel's changes, compare and history views to display one file's unified diff with line gutters. */
export default function GitDiffViewer({ diff, isMobile, wrapText }: GitDiffViewerProps) {
  // Render a bounded parsed preview to keep huge commit diffs from freezing the UI thread.
  const preview = useMemo(() => parseUnifiedDiff(diff || ''), [diff]);
  const isPreviewTruncated = preview.isCharacterTruncated || preview.isLineTruncated;

  if (!diff) {
    return (
      <div className="p-4 text-center text-[12.5px] text-foreground/45">
        No diff available
      </div>
    );
  }

  const wrapCode = isMobile && wrapText;

  return (
    <div className="diff-viewer overflow-x-auto bg-[var(--k-surface-card)] font-mono text-[11.5px] leading-[1.58]">
      {isPreviewTruncated && (
        <div className="border-b border-black/[0.06] bg-amber-500/8 px-3 py-1.5 font-sans text-[11.5px] text-amber-700 dark:border-white/[0.08] dark:text-amber-300">
          Large diff preview: rendering is limited to keep the tab responsive.
        </div>
      )}
      <div className={wrapCode ? 'w-full' : 'min-w-max'}>
        {preview.rows.map((row, index) => {
          if (row.kind === 'hunk') {
            return (
              <div
                key={index}
                className="flex border-y border-black/[0.05] bg-black/[0.03] px-2.5 py-1 text-[11px] text-foreground/50 first:border-t-0 dark:border-white/[0.06] dark:bg-white/[0.04]"
              >
                <span className="select-none">{row.text}</span>
              </div>
            );
          }

          if (row.kind === 'meta') {
            return (
              <div
                key={index}
                className="px-3 py-0.5 text-[11px] text-foreground/45"
              >
                {row.text}
              </div>
            );
          }

          const isAdd = row.kind === 'add';
          const isDel = row.kind === 'del';

          return (
            <div
              key={index}
              className={`flex items-stretch ${
                isAdd
                  ? 'bg-emerald-500/[0.11] text-[#1a7f4b] dark:bg-emerald-400/[0.12] dark:text-[#3fb978]'
                  : isDel
                    ? 'bg-red-500/[0.10] text-[#cf222e] dark:bg-red-400/[0.12] dark:text-[#ff7b72]'
                    : 'text-foreground/75'
              }`}
            >
              {/* Dual line-number gutters (old | new) */}
              <span
                aria-hidden="true"
                className="w-9 flex-shrink-0 select-none border-r border-black/[0.05] pr-1.5 text-right text-[10.5px] tabular-nums text-foreground/30 dark:border-white/[0.06]"
              >
                {row.oldLine ?? ''}
              </span>
              <span
                aria-hidden="true"
                className="w-9 flex-shrink-0 select-none border-r border-black/[0.05] pr-1.5 text-right text-[10.5px] tabular-nums text-foreground/30 dark:border-white/[0.06]"
              >
                {row.newLine ?? ''}
              </span>
              <span
                aria-hidden="true"
                className={`w-4 flex-shrink-0 select-none text-center font-medium ${
                  isAdd ? 'opacity-85' : isDel ? 'opacity-85' : 'opacity-25'
                }`}
              >
                {row.sign}
              </span>
              <span
                className={`min-w-0 flex-1 pr-3 ${
                  wrapCode ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                }`}
              >
                {row.text || ' '}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
