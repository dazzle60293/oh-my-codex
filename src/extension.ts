import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { CodexRpc } from './rpc';
import { History, Session, Workspace } from './session';
import { answerQuestions } from './questions';
import { runCommand } from './actions';
import { shortTitle, type Bookmark, type FromTab, type HistoryEntry, type TabState, type ToTab, type ViewState } from './protocol';

declare const WEBVIEW_JS: string;
declare const WEBVIEW_CSS: string;

const viewType = 'codexSessions.chat';
const webviewOptions = { enableScripts: true, localResourceRoots: [] };
const { window, commands, workspace } = vscode;

function fileReference(cwd: string, uri: vscode.Uri, selection: vscode.Selection | undefined) {
  const path = relative(cwd, uri.fsPath);
  if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw new Error('Choose a file in ' + cwd);
  if (!selection || selection.isEmpty) return path;
  const end = selection.end.line + (selection.end.character === 0 ? 0 : 1);
  return path + ':' + (selection.start.line + 1) + '-' + end;
}

function editorContext(cwd: string) {
  const files = window.tabGroups.all.flatMap(group => group.tabs.map(tab => tab.input))
    .filter((input): input is vscode.TabInputText => input instanceof vscode.TabInputText &&
      workspace.getWorkspaceFolder(input.uri)?.uri.fsPath === cwd);
  return files.map(({ uri }) => fileReference(cwd, uri, window.visibleTextEditors.find(
    editor => editor.document.uri.toString() === uri.toString())?.selection)).join('\n');
}

function html(initial: ViewState) {
  const nonce = randomBytes(20).toString('hex');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">${WEBVIEW_CSS}</style>
</head>
<body data-tab="${encodeURIComponent(JSON.stringify(initial))}">
<script nonce="${nonce}">${WEBVIEW_JS}</script>
</body></html>`;
}

function showError(error: unknown) {
  void window.showErrorMessage('oh-my-codex — ' + (error instanceof Error ? error.message : String(error)));
}

async function confirmFullAccess(title: string) {
  const allow = 'Enable Full access';
  const choice = await window.showWarningMessage('Enable Full access for “' + title + '”?', {
    modal: true,
    detail: 'Codex can run commands, access the network and change files outside this workspace without asking. This applies to this tab only.',
  }, allow);
  return choice === allow;
}

function tabStatus(state: ViewState) {
  if (state.approval) return '◆ ';
  if (state.error) return '! ';
  if (state.phase === 'running' || state.phase === 'starting') return '● ';
  return '';
}

class Editors {
  private readonly roots = new Map<string, Workspace>();
  private readonly panels = new Map<vscode.WebviewPanel, Session>();
  private nextTab = 1;

  constructor(private readonly context: vscode.ExtensionContext) {}

  private root(cwd: string) {
    if (!workspace.isTrusted || !workspace.workspaceFolders?.some(f => f.uri.fsPath === cwd)) {
      throw new Error('Open and trust the workspace folder for this Codex session.');
    }
    let root = this.roots.get(cwd);
    if (!root) {
      root = new Workspace(cwd, events => {
        const executable = workspace.getConfiguration('codexSessions').get<string>('executable');
        if (!executable || (executable !== 'codex' && !isAbsolute(executable))) {
          throw new Error('Set codexSessions.executable to an absolute path or codex.');
        }
        return new CodexRpc(executable, cwd, this.context.extension.packageJSON.version, events);
      }, answerQuestions, () => editorContext(cwd));
      this.roots.set(cwd, root);
    }
    return root;
  }

  private async folder() {
    const active = this.active();
    if (active) return active.state.cwd;
    const editor = window.activeTextEditor;
    const current = editor && workspace.getWorkspaceFolder(editor.document.uri);
    if (current) return current.uri.fsPath;
    const folders = workspace.workspaceFolders;
    if (!folders?.length) throw new Error('Open a workspace folder to start Codex.');
    if (folders.length === 1) return folders[0].uri.fsPath;
    return (await window.showWorkspaceFolderPick({ placeHolder: 'Choose a folder for Codex' }))?.uri.fsPath;
  }

  active() {
    for (const [panel, session] of this.panels) if (panel.active) return session;
  }

  async create() {
    const cwd = await this.folder();
    if (!cwd) return;
    this.open({ cwd, title: 'Codex ' + this.nextTab++ });
  }

  add(uri: vscode.Uri | undefined) {
    const editor = window.activeTextEditor;
    const file = uri ?? editor?.document.uri;
    const cwd = file && workspace.getWorkspaceFolder(file)?.uri.fsPath;
    if (!file || !cwd) throw new Error('Choose a workspace file to add.');
    const selection = editor?.document.uri.toString() === file.toString() ? editor.selection : undefined;
    const path = fileReference(cwd, file, selection);
    const last = [...this.panels].reverse().find(([, session]) => session.state.cwd === cwd);
    const session = last ? last[1] : this.open({ cwd, title: 'Codex ' + this.nextTab++ });
    if (last) last[0].reveal(last[0].viewColumn);
    session.post({ type: 'attach', path });
  }

  async history() {
    const active = this.active();
    if (active) return active.post({ type: 'showHistory' });
    const cwd = await this.folder();
    if (!cwd) return;
    type Entry = vscode.QuickPickItem & { thread?: HistoryEntry };
    const picker = window.createQuickPick<Entry>();
    const rescan = { iconPath: new vscode.ThemeIcon('refresh'), tooltip: 'Scan session files for missing history' };
    let hidden = false;
    const history = new History(this.root(cwd), list => {
      if (hidden) return;
      if (list.error) {
        picker.hide();
        showError(list.error);
        return;
      }
      const activeId = picker.activeItems[0]?.thread?.id;
      const rows: Entry[] = list.entries.map(thread => ({ label: thread.title.replaceAll('$(', '＄('), thread }));
      if (list.more) rows.push({ label: '$(chevron-down) Load older sessions', alwaysShow: true });
      picker.items = rows;
      const active = activeId && rows.find(row => row.thread?.id === activeId);
      if (active) picker.activeItems = [active];
      picker.busy = list.busy;
      picker.buttons = list.busy ? [] : [rescan];
      picker.placeholder = rows.length || list.busy ? 'Search sessions' : 'No sessions in this workspace. Refresh to scan files.';
    });
    picker.title = 'oh-my-codex · Session history';
    picker.keepScrollPosition = true;
    picker.onDidHide(() => { hidden = true; picker.dispose(); });
    picker.onDidTriggerButton(() => void history.load('rescan'));
    picker.onDidAccept(() => {
      const selected = picker.selectedItems[0];
      if (!selected) return;
      if (selected.thread) {
        picker.hide();
        this.select(cwd, selected.thread, undefined);
      } else if (!picker.busy) void history.load('older');
    });
    void history.load('index');
    picker.show();
  }

  private select(cwd: string, entry: HistoryEntry, origin: Session | undefined) {
    this.root(cwd);
    for (const [panel, session] of this.panels) {
      if (session.state.threadId === entry.id && session.state.cwd === cwd) {
        panel.reveal(panel.viewColumn);
        return;
      }
    }
    if (origin?.resumeIfEmpty(entry)) return;
    this.open({ cwd, threadId: entry.id, title: entry.title });
  }

  /** Timing lines go to the "oh-my-codex" output channel (View > Output) so open speed can be checked. */
  private readonly timing = window.createOutputChannel('oh-my-codex');
  private openedAt = 0;
  private tabCount = 0;

  private open(tab: TabState) {
    this.openedAt = performance.now();
    this.root(tab.cwd);
    const panel = window.createWebviewPanel(viewType, shortTitle(tab.title), vscode.ViewColumn.Active,
      { ...webviewOptions, retainContextWhenHidden: true });
    return this.bind(panel, tab);
  }

  async rename(session: Session | undefined) {
    if (!session?.state.threadId) throw new Error('Send a first message before renaming the session.');
    const name = await window.showInputBox({ title: 'Rename Codex session', value: session.state.title,
      validateInput: value => value.trim().length > 0 ? null : 'Enter a session name' });
    if (name) await session.rename(name.trim());
  }

  restore(panel: vscode.WebviewPanel, saved: unknown) {
    if (!saved || typeof saved !== 'object' || !('cwd' in saved) || typeof saved.cwd !== 'string' ||
        !('title' in saved) || typeof saved.title !== 'string') {
      throw new Error('Missing saved Codex tab. Open Session History to resume it.');
    }
    const number = /^Codex (\d+)$/.exec(saved.title);
    if (number) this.nextTab = Math.max(this.nextTab, Number(number[1]) + 1);
    panel.webview.options = webviewOptions;
    const threadId = 'threadId' in saved && typeof saved.threadId === 'string' ? saved.threadId : undefined;
    const { model, effort, serviceTier, mode, access, ide } = saved as TabState;
    this.bind(panel, { cwd: saved.cwd, title: saved.title, threadId, model, effort, serviceTier, mode, access, ide });
  }

  private bind(panel: vscode.WebviewPanel, tab: TabState) {
    const t0 = this.openedAt || performance.now();
    const id = ++this.tabCount;
    let loggedLoaded = false;
    const lap = (what: string) => this.timing.appendLine(
      `${new Date().toISOString().slice(11, 23)}  tab ${id}${tab.threadId ? ' (existing session)' : ' (new)'}: ${what} ${Math.round(performance.now() - t0)} ms`);
    lap('panel created');
    const icon = (theme: string) => vscode.Uri.joinPath(this.context.extensionUri, 'media', 'sessions-' + theme + '.svg');
    panel.iconPath = { light: icon('light'), dark: icon('dark') };
    let refresh = false;
    const root = this.root(tab.cwd);
    const storage = this.context.workspaceState;
    const bookmarkKey = (threadId: string) => 'bookmarks.' + threadId;
    const bookmarks = (threadId: string) => storage.get<Bookmark[]>(bookmarkKey(threadId)) ?? [];
    let pending: ToTab[] | undefined = [];
    const session = new Session(root, tab, event => {
      if (!this.panels.has(panel)) return;
      if (event.type === 'update') {
        if (!loggedLoaded && event.state.threadId && event.state.phase !== 'loading') {
          loggedLoaded = true;
          lap('session loaded after');
        }
        const title = tabStatus(event.state) + shortTitle(event.state.title);
        if (panel.title !== title) panel.title = title;
        if (event.reset && event.state.threadId && panel.visible) {
          void panel.webview.postMessage({ type: 'bookmarks', entries: bookmarks(event.state.threadId) });
        }
        if (!panel.visible) refresh = true;
      } else if (pending) {
        pending.push(event);
        return;
      }
      if (panel.visible || event.type !== 'update' || !event.items.length) void panel.webview.postMessage(event);
    }, confirmFullAccess);
    const history = new History(root, session.post);
    this.panels.set(panel, session);
    const dispatch = async (action: FromTab) => {
      switch (action.type) {
        case 'ready':
          lap('webview ready after');
          session.flush(true);
          void session.prefetchModels();
          for (const event of pending ?? []) void panel.webview.postMessage(event);
          pending = undefined;
          return;
        case 'command':
          switch (action.name) {
            case 'new': return this.create();
            case 'history': return session.post({ type: 'showHistory' });
            case 'rename': return this.rename(session);
            case 'attach': {
              const files = await window.showOpenDialog({ defaultUri: vscode.Uri.file(tab.cwd),
                openLabel: 'Insert file reference', canSelectMany: true });
              for (const file of files ?? []) session.post({ type: 'attach', path: fileReference(tab.cwd, file, undefined) });
              return;
            }
            case 'fork': return this.open(await session.fork());
            case 'model':
            case 'reasoning': {
              const started = performance.now();
              await runCommand(session, action.name);
              this.timing.appendLine(`${new Date().toISOString().slice(11, 23)}  tab ${id}: /${action.name} list ready ${Math.round(performance.now() - started)} ms`);
              return;
            }
            default: return runCommand(session, action.name);
          }
        case 'choose': return session.choose(action.kind, action.value);
        case 'selectMode': return session.selectMode(action.value);
        case 'history': return history.load(action.action);
        case 'open': {
          return this.select(tab.cwd, history.entry(action.id), action.target === 'current' ? session : undefined);
        }
        case 'retry': return session.resume();
        case 'older': return session.older(undefined);
        case 'copy':
          await vscode.env.clipboard.writeText(session.response(action.id));
          return session.post({ type: 'copied', id: action.id });
        case 'bookmark':
        case 'unbookmark':
        case 'jump': {
          const { threadId } = session.state;
          if (!threadId) throw new Error('No active session for bookmarks.');
          const saved = bookmarks(threadId);
          if (action.type === 'jump') {
            if (!saved.some(entry => entry.id === action.id)) throw new Error('This bookmark was removed.');
            await session.older(action.id);
            session.response(action.id);
            return session.post({ type: 'reveal', id: action.id });
          }
          const entries = saved.filter(entry => entry.id !== action.id);
          if (action.type === 'bookmark') {
            session.response(action.id);
            if (typeof action.label !== 'string' || action.label.length > 100) throw new Error('Invalid bookmark preview.');
            entries.unshift({ id: action.id, label: action.label || 'Bookmarked response' });
          }
          await storage.update(bookmarkKey(threadId), entries.length ? entries : undefined);
          return session.post({ type: 'bookmarks', entries: bookmarks(threadId) });
        }
        case 'rename': {
          const title = typeof action.title === 'string' ? action.title.trim().replace(/\s+/g, ' ') : '';
          if (!title || title.length > 200) throw new Error('Enter a session name up to 200 characters.');
          return session.rename(title);
        }
        case 'pasteImage': {
          const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[action.mime];
          const bytes = typeof action.data === 'string' ? Buffer.from(action.data, 'base64') : undefined;
          if (!ext || !bytes?.length || bytes.length > 20 * 1024 * 1024 || !/^[\w-]{1,64}$/.test(action.id)) {
            session.post({ type: 'imageFailed', id: action.id });
            throw new Error('Cannot attach that image (PNG, JPEG, GIF or WebP up to 20 MB).');
          }
          const dir = this.pasteDir();
          await fs.mkdir(dir, { recursive: true });
          const path = join(dir, action.id + '.' + ext);
          await fs.writeFile(path, bytes);
          return session.post({ type: 'imageSaved', id: action.id, path });
        }
        case 'send':
        case 'queue': {
          const dir = this.pasteDir() + sep;
          const images = action.prompt.images;
          if (images && (!Array.isArray(images) || images.length > 10 ||
              images.some(path => typeof path !== 'string' || !path.startsWith(dir) || path.includes('..')))) {
            throw new Error('Invalid image attachment.');
          }
          return session.submit(action.type, action.prompt);
        }
        case 'decide': return session.decide(action.id, action.decision);
      }
    };
    panel.webview.onDidReceiveMessage(action => dispatch(action).catch(error => session.fail(error)));
    panel.onDidChangeViewState(() => {
      if (panel.active) {
        this.panels.delete(panel);
        this.panels.set(panel, session);
      }
      if (panel.visible && refresh) {
        refresh = false;
        session.flush(true);
      }
    });
    panel.onDidDispose(() => {
      this.panels.delete(panel);
      void session.close().catch(showError);
    });
    panel.webview.html = html(session.state);
    if (tab.threadId) void session.resume();
    return session;
  }

  /** Pasted images live in extension storage on the workspace host, where the Codex CLI can read them. */
  pasteDir() {
    return join(this.context.globalStorageUri.fsPath, 'pasted');
  }

  /** Delete pasted images older than a week. */
  async sweepPastes() {
    const dir = this.pasteDir();
    const old = Date.now() - 7 * 24 * 3600 * 1000;
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      const path = join(dir, name);
      if ((await fs.stat(path).catch(() => undefined))?.mtimeMs! < old) await fs.rm(path, { force: true });
    }
  }

  dispose() {
    this.timing.dispose();
    for (const root of this.roots.values()) root.dispose();
  }
}

export function activate(context: vscode.ExtensionContext) {
  const editors = new Editors(context);
  void editors.sweepPastes();
  const status = window.createStatusBarItem('codexSessions.new', vscode.StatusBarAlignment.Left, 20);
  status.text = '$(comment-add) oh-my-codex';
  status.tooltip = 'New Codex Tab';
  status.command = 'codexSessions.new';
  status.show();
  context.subscriptions.push(editors, status,
    commands.registerCommand('codexSessions.new', () => editors.create().catch(showError)),
    commands.registerCommand('codexSessions.add', uri => editors.add(uri)),
    commands.registerCommand('codexSessions.history', () => editors.history().catch(showError)),
    commands.registerCommand('codexSessions.rename', () => editors.rename(editors.active()).catch(showError)),
    window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(panel, state) { editors.restore(panel, state); },
    }));
}
