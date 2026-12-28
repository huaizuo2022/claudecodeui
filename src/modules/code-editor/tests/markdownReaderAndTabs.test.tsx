import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import type { CodeEditorFile, Project } from '@/shared/types';
import {
  extractMarkdownHeadings,
  resolveDocumentLink,
} from '@/modules/code-editor/utils/markdownDocument';

const { openFileInEditor, openDirectory, insertComposerText, readFile, saveFile } = vi.hoisted(() => ({
  openFileInEditor: vi.fn(),
  openDirectory: vi.fn(),
  insertComposerText: vi.fn(),
  readFile: vi.fn(),
  saveFile: vi.fn(),
}));

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({
    openFile: vi.fn(),
    openFileInEditor,
    openDirectory,
    openSettings: vi.fn(),
    refreshProjects: vi.fn(),
    insertComposerText,
  }),
}));

vi.mock('@/shared/api', () => ({
  api: { readFile, saveFile },
  readApiJson: async (response: { json: () => Promise<unknown> }) => response.json(),
}));

vi.mock('@/shared/context/ThemeContext', () => ({
  useTheme: () => ({ isDarkMode: false, toggleDarkMode: () => undefined }),
}));

vi.mock('@uiw/react-codemirror', () => {
  function CodeMirrorStub({ value, onChange }: { value: string; onChange?: (value: string) => void }) {
    return (
      <textarea
        data-testid="codemirror-editor"
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
      />
    );
  }
  return { default: CodeMirrorStub };
});

const { default: CodeEditor } = await import('@/modules/code-editor/CodeEditor');
const { default: MarkdownPreview } = await import('@/modules/code-editor/markdown/MarkdownPreview');
const { useEditorSidebar } = await import('@/modules/code-editor/hooks/useEditorSidebar');

beforeEach(() => {
  openFileInEditor.mockReset();
  openDirectory.mockReset();
  insertComposerText.mockReset();
  readFile.mockReset();
  saveFile.mockReset();
});

test('extractMarkdownHeadings skips fenced code and deduplicates slugs', () => {
  const md = [
    '# 架构设计',
    '```md',
    '# Not a heading',
    '```',
    '## Overview',
    '### Details',
    '## Overview',
  ].join('\n');

  const headings = extractMarkdownHeadings(md);
  assert.deepEqual(headings, [
    { id: '架构设计', level: 1, text: '架构设计' },
    { id: 'overview', level: 2, text: 'Overview' },
    { id: 'details', level: 3, text: 'Details' },
    { id: 'overview-1', level: 2, text: 'Overview' },
  ]);
});

test('resolveDocumentLink resolves relative .md paths and line numbers against current file', () => {
  assert.deepEqual(
    resolveDocumentLink('./sub/spec.md', 'docs/plan/README.md'),
    { path: 'docs/plan/sub/spec.md', line: null },
  );
  assert.deepEqual(
    resolveDocumentLink('../guide.md#intro', 'docs/plan/README.md'),
    { path: 'docs/guide.md', line: null },
  );
  assert.deepEqual(
    resolveDocumentLink('src/app.ts:42', 'README.md'),
    { path: 'src/app.ts', line: 42 },
  );
  assert.equal(resolveDocumentLink('https://example.com/a.md', 'README.md'), null);
  assert.equal(resolveDocumentLink('#section', 'README.md'), null);
});

test('CodeEditor opens .md files in Preview mode by default and switches to Edit on click', async () => {
  readFile.mockResolvedValue({
    ok: true,
    json: async () => ({ content: '# Design Doc\n\n## Details\n\nSee [other](./other.md).' }),
  });

  const mdFile: CodeEditorFile = { name: 'README.md', path: 'docs/README.md', projectId: 'p1' };
  render(<CodeEditor file={mdFile} onClose={vi.fn()} />);

  // Preview renders heading directly and does not mount CodeMirror initially.
  await screen.findByRole('heading', { name: 'Design Doc' });
  assert.equal(screen.queryByTestId('codemirror-editor'), null);

  // Clicking the relative link opens inside the current window via openFileInEditor.
  fireEvent.click(screen.getByRole('link', { name: 'other' }));
  assert.deepEqual(openFileInEditor.mock.calls, [['docs/other.md', null]]);

  // Switching to Edit mounts CodeMirror with the raw markdown source.
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  const editor = await screen.findByTestId<HTMLTextAreaElement>('codemirror-editor');
  assert.match(editor.value, /# Design Doc/);
});

test('CodeEditor opens .md:line references directly in Edit mode', async () => {
  readFile.mockResolvedValue({
    ok: true,
    json: async () => ({ content: '# Line target\n\nBody' }),
  });

  const mdLineFile: CodeEditorFile = { name: 'README.md', path: 'docs/README.md', projectId: 'p1', line: 3 };
  render(<CodeEditor file={mdLineFile} onClose={vi.fn()} />);

  const editor = await screen.findByTestId<HTMLTextAreaElement>('codemirror-editor');
  await waitFor(() => assert.match(editor.value, /# Line target/));
});

test('MarkdownPreview renders toggleable TOC for multi-heading documents', () => {
  render(
    <MarkdownPreview
      content={'# Title\n\n## Part A\n\nText\n\n## Part B\n\nMore'}
      filePath="docs/spec.md"
    />,
  );

  const tocButton = screen.getByRole('button', { name: /目录 \(3\)/ });
  fireEvent.click(tocButton);
  assert.ok(screen.getByRole('navigation', { name: 'Document outline' }));
  assert.ok(screen.getByRole('button', { name: 'Part A' }));
  assert.ok(screen.getByRole('button', { name: 'Part B' }));
});

test('useEditorSidebar accumulates multiple tabs, switches between them, and closes gracefully', () => {
  const project: Project = { projectId: 'p1', displayName: 'repo', fullPath: '/repo', path: '/repo' };
  const { result } = renderHook(() => useEditorSidebar({ selectedProject: project, isMobile: false }));

  act(() => {
    result.current.handleFileOpen('docs/a.md');
    result.current.handleFileOpen('docs/b.md');
  });

  assert.equal(result.current.openFiles.length, 2);
  assert.equal(result.current.editingFile?.path, 'docs/b.md');

  act(() => {
    result.current.handleSelectTab(result.current.openFiles[0]);
  });
  assert.equal(result.current.editingFile?.path, 'docs/a.md');

  act(() => {
    result.current.handleCloseTab(result.current.openFiles[0]);
  });
  assert.equal(result.current.openFiles.length, 1);
  assert.equal(result.current.editingFile?.path, 'docs/b.md');

  act(() => {
    result.current.handleCloseEditor();
  });
  assert.equal(result.current.openFiles.length, 0);
  assert.equal(result.current.editingFile, null);
});
