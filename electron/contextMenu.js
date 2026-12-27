import { fileURLToPath } from 'node:url';
import { Menu, clipboard, shell } from 'electron';

/**
 * Attaches a native macOS right-click context menu to the main workbench webContents.
 */
export function attachNativeContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const items = [];

    if (params.isEditable) {
      items.push(
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切', enabled: params.editFlags.canCut },
        { role: 'copy', label: '拷贝', enabled: params.editFlags.canCopy },
        { role: 'paste', label: '粘贴', enabled: params.editFlags.canPaste },
        { role: 'selectAll', label: '全选', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      items.push(
        { role: 'copy', label: '拷贝' },
        {
          label: '在浏览器中搜索',
          click: () => {
            const q = encodeURIComponent(params.selectionText.trim().slice(0, 200));
            void shell.openExternal(`https://www.google.com/search?q=${q}`);
          },
        },
      );
    }

    if (params.linkURL) {
      if (items.length > 0) items.push({ type: 'separator' });
      const isFileLink = /^file:\/\//i.test(params.linkURL);
      if (isFileLink) {
        const resolveFilePath = () => {
          try {
            const parsed = new URL(params.linkURL);
            parsed.hash = '';
            parsed.search = '';
            return fileURLToPath(parsed);
          } catch {
            return null;
          }
        };
        items.push(
          {
            label: '打开本地文件',
            click: () => {
              const target = resolveFilePath();
              if (target) {
                void shell.openPath(target).then((err) => {
                  if (err) shell.showItemInFolder(target);
                });
              }
            },
          },
          {
            label: '在访达中显示',
            click: () => {
              const target = resolveFilePath();
              if (target) shell.showItemInFolder(target);
            },
          },
          {
            label: '拷贝文件路径',
            click: () => clipboard.writeText(resolveFilePath() || params.linkURL),
          },
        );
      } else {
        items.push(
          {
            label: '在默认浏览器中打开链接',
            click: () => {
              void shell.openExternal(params.linkURL).catch(() => {});
            },
          },
          {
            label: '拷贝链接地址',
            click: () => clipboard.writeText(params.linkURL),
          },
        );
      }
    }

    if (items.length > 0) items.push({ type: 'separator' });
    items.push(
      {
        label: '重新加载',
        click: () => win.webContents.reload(),
      },
      {
        label: '检查元素',
        click: () => win.webContents.inspectElement(params.x, params.y),
      },
    );

    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: win });
  });
}
