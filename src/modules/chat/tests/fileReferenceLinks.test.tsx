import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { test, vi } from 'vitest';

/**
 * Regression guard: what a file reference in a chat message hands to the
 * editor. Both suffix helpers are anchored at the end of the string, so a
 * reference picked up from the link text — which, unlike the href, keeps the
 * whitespace around it — used to reach the API with `:12 ` still attached and
 * answer a 404.
 */

const openFileInEditor = vi.fn();
const openDirectory = vi.fn();

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ openFileInEditor, openDirectory }),
}));

const { Markdown } = await import('@/modules/chat/transcript/Markdown');

const clickReference = (markdown: string, linkText: string) => {
  openFileInEditor.mockReset();
  openDirectory.mockReset();
  const { unmount } = render(<Markdown>{markdown}</Markdown>);
  fireEvent.click(screen.getByText(linkText));
  unmount();
};

test('a `path:line` reference opens the path without its suffix, at that line', () => {
  clickReference('See [src/foo.ts:130](src/foo.ts:130).', 'src/foo.ts:130');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', 130]);
});

test('whitespace around a reference taken from the link text is dropped', () => {
  clickReference('See [`src/foo.ts:12` ]().', 'src/foo.ts:12');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', 12]);
});

test('a directory reference goes to the file tree, not the editor', () => {
  clickReference('See [decisions/](decisions/).', 'decisions/');
  assert.equal(openFileInEditor.mock.calls.length, 0);
  assert.deepEqual(openDirectory.mock.calls[0], ['decisions/']);
});

test('a plain file reference opens with no line', () => {
  clickReference('See [src/foo.ts](src/foo.ts).', 'src/foo.ts');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', null]);
});

test('bare inline code local markdown and source paths open in the current window', () => {
  clickReference('Read `docs/design.md` and `src/app.ts:42` and `README.md`.', 'docs/design.md');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['docs/design.md', null]);

  clickReference('Read `src/app.ts:42`.', 'src/app.ts:42');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/app.ts', 42]);

  clickReference('Read `README.md`.', 'README.md');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['README.md', null]);
});

test('ordinary inline code identifiers are not turned into file links', () => {
  openFileInEditor.mockReset();
  const { container } = render(<Markdown>{'Use `console.log` and `<br>` and `foo.bar`.'}</Markdown>);
  assert.equal(container.querySelectorAll('button').length, 0);
  assert.equal(openFileInEditor.mock.calls.length, 0);
});
