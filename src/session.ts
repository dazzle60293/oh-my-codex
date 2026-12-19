import { CodexRpc, type Params, type RpcId } from './rpc';
import { compactThread, listModels, modelSettings, startReview, type ReviewTarget, type Skill } from './commands';
import { approvalFor, message, permissionMode, preview, retainedAccess, titleOf, type Access, type Approval,
  type HistoryAction, type HistoryEntry, type HistoryList, type ModeSelection, type PickerKind, type PickerList,
  type Preferences, type Prompt, type Submission, type TabState, type ThreadInfo, type ToTab, type ViewState } from './protocol';
import type { TranscriptItem } from './transcript';

type Client = Pick<CodexRpc, 'call' | 'reply' | 'reject' | 'dispose'>;
type Events = ConstructorParameters<typeof CodexRpc>[3];
type HistoryPage = { data: ThreadInfo[]; nextCursor: string | null };

function policy(mode: Access) {
  switch (mode) {
    case 'manual': return { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'user' };
    case 'autoReview': return { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' };
    case 'full': return { permissions: ':danger-full-access', approvalPolicy: 'never' };
    case 'ask': return { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' };
    case 'readOnly': return { permissions: ':read-only', approvalPolicy: 'never' };
    default: throw new Error('Unknown permission mode.');
  }
}

function modeSettings(options: Preferences) {
  const { mode, model, effort } = options;
  return { ...policy(permissionMode(options)),
    collaborationMode: mode && { mode, settings: { model, reasoning_effort: effort ?? null, developer_instructions: null } } };
}

function errorText(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return /model_not_found|model_not_in_accessible_catalog/.test(text)
    ? 'This model is unavailable for your account. Use /model to choose an available model.' : text;
}

export class Workspace {
  private client?: Client;
  private ready?: Promise<Client>;
  private firstPage?: Promise<HistoryPage>;
  private recent: ThreadInfo[] = [];
  readonly sessions = new Set<Session>();

  constructor(readonly cwd: string, private readonly connect: (events: Events) => Client & { start(): Promise<void> },
    readonly ask: (params: Params) => Promise<Params>, readonly editorContext: () => string) {}

  private find(threadId: string) {
    if (!threadId) return;
    for (const session of this.sessions) if (session.state.threadId === threadId) return session;
  }

  open() {
    if (!this.ready) {
      const client = this.connect({
        notify: (method, p) => this.find(p.threadId)?.notify(method, p),
        request: (id, method, p) => {
          const session = this.find(p.threadId);
          if (session) session.request(id, method, p);
          else client.reject(id, 'No open session for ' + method);
        },
        closed: error => {
          this.ready = undefined;
          this.client = undefined;
          for (const session of this.sessions) session.disconnected(error);
        },
      });
      this.client = client;
      this.ready = Promise.resolve().then(() => client.start()).then(() => client);
    }
    return this.ready;
  }

  get recentThreads(): readonly ThreadInfo[] {
    return this.recent;
  }

  history(cursor: string | null, mode: 'index' | 'rescan') {
    if (cursor !== null) return this.list(cursor, mode);
    if (!this.firstPage) {
      this.firstPage = this.list(null, mode).then(page => {
        this.recent = page.data;
        return page;
      }).finally(() => { this.firstPage = undefined; });
    }
    return this.firstPage;
  }

  private async list(cursor: string | null, mode: 'index' | 'rescan') {
    return (await this.open()).call<HistoryPage>('thread/list', {
      cwd: this.cwd, sourceKinds: ['appServer', 'vscode', 'cli'], sortKey: 'updated_at', limit: 60, cursor,
      useStateDbOnly: mode === 'index',
    });
  }

  dispose() {
    this.client?.dispose();
  }
}

export class History {
  private readonly entries = new Map<string, HistoryEntry>();
  private cursor: string | null = null;
  private request = 0;

  constructor(private readonly workspace: Workspace, private readonly post: (list: HistoryList) => void) {}

  entry(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('This session is no longer listed. Open history again.');
    return entry;
  }

  private add(threads: readonly ThreadInfo[]) {
    for (const thread of threads) this.entries.set(thread.id, { id: thread.id, title: titleOf(thread) });
  }

  async load(action: HistoryAction) {
    const request = ++this.request;
    if (action === 'index') {
      this.entries.clear();
      this.cursor = null;
      this.add(this.workspace.recentThreads);
    }
    const cursor = action === 'older' ? this.cursor : null;
    this.post({ type: 'history', entries: [...this.entries.values()], busy: true, more: !!this.cursor });
    try {
      const page = await this.workspace.history(cursor, action === 'rescan' ? 'rescan' : 'index');
      if (request !== this.request) return;
      if (!cursor) this.entries.clear();
      this.add(page.data);
      this.cursor = page.nextCursor;
      this.post({ type: 'history', entries: [...this.entries.values()], busy: false, more: !!this.cursor });
    } catch (error) {
      if (request !== this.request) return;
      this.post({ type: 'history', entries: [...this.entries.values()], busy: false, more: !!this.cursor,
        error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export class Session {
  readonly state: ViewState;
  private client?: Client;
  private items = new Map<string, TranscriptItem>();
  private readonly changes = new Set<string>();
  private readonly approvals = new Map<RpcId, { prompt: Approval; permissions?: Params }>();
  private turnId?: string;
  private cursor: string | null = null;
  private timer?: NodeJS.Timeout;
  private closed = false;
  private loadingEvents?: { method: string; params: Params }[];
  private starting?: Promise<Params>;
  private readonly skills = new Map<string, Skill>();
  private picker?: { kind: PickerKind; options: Map<string, Preferences> };

  constructor(readonly workspace: Workspace, tab: TabState, readonly post: (event: ToTab) => void,
    private readonly confirmFullAccess: (title: string) => Promise<boolean>) {
    this.state = { ...tab, access: retainedAccess(tab.access), phase: tab.threadId ? 'loading' : 'ready', older: false };
    this.workspace.sessions.add(this);
  }

  private update(item: TranscriptItem) {
    this.items.set(item.id, item);
    this.changes.add(item.id);
    if (!this.timer) this.timer = setTimeout(() => this.flush(false), 50);
  }

  flush(reset: boolean) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.closed) return;
    const items = reset ? [...this.items.values()] : Array.from(this.changes, id => this.items.get(id)!);
    this.changes.clear();
    this.post({ type: 'update', state: { ...this.state, older: !!this.cursor,
      approval: this.approvals.values().next().value?.prompt }, items, reset });
  }

  fail(error: unknown) {
    this.state.error = errorText(error);
    this.flush(false);
  }

  disconnected(error: Error) {
    if (!this.client && !this.state.threadId) return;
    this.client = undefined;
    this.approvals.clear();
    this.turnId = undefined;
    this.restoreQueue();
    this.state.phase = this.state.threadId ? 'disconnected' : 'ready';
    this.fail(error);
  }

  resumeIfEmpty(entry: HistoryEntry) {
    if (this.closed || this.state.threadId || this.state.phase !== 'ready') return false;
    this.state.threadId = entry.id;
    this.state.title = entry.title;
    void this.resume();
    return true;
  }

  private threadOptions(access: Access) {
    const { cwd, model, effort, serviceTier } = this.state;
    return { cwd, model, serviceTier, config: effort ? { model_reasoning_effort: effort } : undefined,
      ...policy(access) };
  }

  private applySettings(result: Params) {
    this.picker = undefined;
    this.state.model = result.model;
    this.state.effort = result.reasoningEffort ?? undefined;
    this.state.serviceTier = result.serviceTier;
    if (this.state.mode === undefined) this.state.mode = result.collaborationMode?.mode;
  }

  async selectMode(value: ModeSelection) {
    if (this.closed) return;
    const running = this.state.phase === 'running';
    if (this.state.phase !== 'ready' && !running) throw new Error('Wait for the session to start before changing permissions.');
    const changingMode = value === 'plan' || value === 'auto';
    if (!changingMode && this.state.mode === 'plan') throw new Error('Leave Plan mode before changing permissions.');
    if (value === this.state.access || value === (this.state.mode === 'plan' ? 'plan' : 'auto')) return;
    const mode = value === 'plan' ? 'plan' : 'default';
    const access = changingMode ? retainedAccess(this.state.access) : value;
    if (!access) throw new Error('Missing permission mode.');
    const settings = modeSettings({ ...this.state, mode, access });
    const { threadId } = this.state;
    // While a turn runs, only record the choice: the next turn/start sends it, and the running turn is untouched.
    const expected = running ? 'running' : 'configuring';
    if (!running) this.state.phase = 'configuring';
    this.flush(false);
    try {
      if (access === 'full' && !await this.confirmFullAccess(this.state.title)) return;
      if (this.closed || this.state.phase !== expected || this.state.threadId !== threadId) return;
      if (!running && threadId && this.client) {
        await this.client.call('thread/settings/update', { threadId, ...settings });
      }
      this.state.mode = mode;
      this.state.access = access;
      this.state.error = undefined;
      this.picker = undefined;
    } finally {
      if (this.state.phase === 'configuring') this.state.phase = 'ready';
      this.flush(false);
    }
  }

  /** The model catalogue rarely changes, so keep it for a few minutes: /model then opens at once. */
  private models?: { at: number; value: ReturnType<typeof listModels> };

  private cachedModels(client: Client) {
    if (!this.models || Date.now() - this.models.at > 5 * 60_000) {
      const value = listModels(client);
      const entry = { at: Date.now(), value };
      this.models = entry;
      value.catch(() => { if (this.models === entry) this.models = undefined; });
    }
    return this.models.value;
  }

  /** Called once the tab has rendered: starts Codex if needed and loads the catalogue ahead of /model. */
  async prefetchModels() {
    if (this.closed) return;
    try {
      this.cachedModels(await this.workspace.open());
    } catch {
      // /model reports the problem if it is still there when asked.
    }
  }

  async showChoices(kind: PickerKind) {
    const picker = { kind, options: new Map<string, Preferences>() };
    this.picker = picker;
    try {
      if (this.state.phase !== 'ready' && this.state.phase !== 'running') {
        throw new Error('Wait for the session to start before changing settings.');
      }
      const client = await this.workspace.open();
      const settings = await modelSettings(client, this.state, await this.cachedModels(client));
      if (picker !== this.picker) return;
      const { models, current, effort, tier } = settings;
      const rows: PickerList['rows'] = [];
      if (kind === 'model') {
        for (const { id, model, displayName, isDefault, efforts, defaultEffort, serviceTiers } of models) {
          const description = [model !== displayName && model, isDefault && 'default'].filter(Boolean).join(' · ');
          rows.push({ value: id, label: displayName, description, current: model === current });
          picker.options.set(id, {
            model, effort: effort && efforts.includes(effort) ? effort : defaultEffort,
            serviceTier: tier && serviceTiers.includes(tier) ? tier : null,
          });
        }
      } else {
        const active = settings.active();
        if (!active.efforts.length) throw new Error('No reasoning levels available for ' + active.displayName);
        for (const level of active.efforts) {
          rows.push({ value: level, label: level, description: '', current: level === (effort ?? active.defaultEffort) });
          picker.options.set(level, { effort: level });
        }
      }
      const gone = kind === 'model' && current && !rows.some(row => row.current)
        ? current + ' is unavailable. Choose another model.' : undefined;
      const notice = [gone, this.state.phase === 'running' && 'Applies from the next turn.'].filter(Boolean).join(' ') || undefined;
      this.post({ type: 'choices', kind, rows, notice });
    } catch (error) {
      if (picker !== this.picker) return;
      this.picker = undefined;
      this.post({ type: 'choices', kind, rows: [], error: errorText(error) });
    }
  }

  async choose(kind: PickerKind, value: string) {
    const options = this.picker && this.picker.kind === kind && this.picker.options.get(value);
    if (!options) throw new Error('This option is no longer available. Open the picker again.');
    this.picker = undefined;
    await this.configure(options);
  }

  async configure(options: Omit<Preferences, 'mode' | 'access'>) {
    const running = this.state.phase === 'running';
    if (this.state.phase !== 'ready' && !running) throw new Error('Wait for the session to start before changing settings.');
    if (!running && this.client && this.state.threadId && (options.model || options.effort || options.serviceTier !== undefined)) {
      await this.client.call('thread/settings/update', { threadId: this.state.threadId, ...options });
    }
    this.picker = undefined;
    Object.assign(this.state, options);
    this.state.error = undefined;
    this.flush(false);
  }

  async resume() {
    const { threadId } = this.state;
    if (!threadId || this.closed || this.loadingEvents) return;
    this.state.access = retainedAccess(this.state.access);
    this.state.phase = 'loading';
    this.state.error = undefined;
    this.flush(false);
    this.loadingEvents = [];
    try {
      const client = await this.workspace.open();
      if (this.closed) return;
      this.client = client;
      const result = await client.call('thread/resume', {
        threadId, ...this.threadOptions(permissionMode(this.state)), excludeTurns: true,
      });
      if (this.closed) return;
      const { thread, turnsBackwardsCursor } = result;
      if (thread.id !== threadId) throw new Error('Codex resumed a different thread.');
      this.state.title = titleOf(thread);
      this.applySettings(result);
      // A still-loaded thread can ignore permission overrides on resume.
      const settings = modeSettings(this.state);
      if (result.activePermissionProfile?.id !== settings.permissions || result.approvalPolicy !== settings.approvalPolicy ||
          (settings.approvalsReviewer && result.approvalsReviewer !== settings.approvalsReviewer) ||
          result.collaborationMode?.mode !== this.state.mode) {
        await client.call('thread/settings/update', { threadId, ...settings });
      }
      const newest = await this.loadPage(client, turnsBackwardsCursor ?? null, 'replace');
      if (this.closed) return;
      this.turnId = thread.status?.type === 'active' && newest?.status === 'inProgress' ? newest.id : undefined;
      this.state.phase = this.turnId ? 'running' : 'ready';
      const queued = this.loadingEvents;
      this.loadingEvents = undefined;
      for (const event of queued) this.notify(event.method, event.params);
      this.flush(true);
    } catch (error) {
      this.loadingEvents = undefined;
      this.state.phase = 'disconnected';
      this.fail(error);
    }
  }

  private async loadPage(client: Client, cursor: string | null, mode: 'replace' | 'prepend') {
    const result = await client.call('thread/turns/list', {
      threadId: this.state.threadId, cursor, sortDirection: 'desc', itemsView: 'full', limit: 20,
    });
    const page = new Map<string, TranscriptItem>();
    const newest = result.data[0];
    for (const turn of result.data.reverse()) {
      for (const raw of turn.items) {
        const item = message(raw);
        if (item) page.set(item.id, item);
      }
      if (turn.status === 'failed') page.set(turn.id, { id: turn.id, type: 'error', text: errorText(turn.error?.message ?? 'Turn failed') });
      if (turn.status === 'interrupted') page.set(turn.id, { id: turn.id, type: 'notice', text: 'Stopped' });
    }
    this.items = mode === 'replace' ? page : new Map([...page, ...this.items]);
    this.cursor = result.nextCursor;
    return newest;
  }

  response(id: string) {
    const item = this.items.get(id);
    if (!item || (item.type !== 'assistant' && item.type !== 'plan') || !item.text.trim()) {
      throw new Error('This response is no longer available.');
    }
    return item.text;
  }

  async older(target: string | undefined) {
    if (target && this.items.has(target)) return;
    if (this.state.phase !== 'ready' || !this.client) throw new Error('Wait for the session to be idle to load earlier replies.');
    if (!this.cursor) return;
    this.state.phase = 'loading';
    this.flush(false);
    try {
      const seen = new Set<string>();
      do {
        if (seen.has(this.cursor)) throw new Error('Codex returned a repeated history cursor.');
        seen.add(this.cursor);
        await this.loadPage(this.client, this.cursor, 'prepend');
      } while (target && !this.items.has(target) && this.cursor && this.client && !this.closed);
      this.state.error = undefined;
    } finally {
      if (this.client) this.state.phase = 'ready';
      this.flush(true);
    }
  }

  addSkill(skill: Skill) {
    this.skills.set(skill.name, skill);
    this.post({ type: 'insert', text: '$' + skill.name + ' ' });
  }

  private input(text: string, images: string[] = []) {
    const words = new Set(text.split(/\s+/));
    const skills = [...this.skills.values()].filter(skill => words.has('$' + skill.name));
    return [{ type: 'text', text, text_elements: [] },
      ...images.map(path => ({ type: 'localImage', path })),
      ...skills.map(({ name, path }) => ({ type: 'skill', name, path }))];
  }

  async submit(action: Submission['type'], prompt: Prompt) {
    if (this.closed) return;
    if (!prompt?.id || !(prompt.text.trim() || prompt.images?.length)) throw new Error('Invalid message.');
    if (this.items.has(prompt.id) || this.state.queued?.some(entry => entry.prompt.id === prompt.id)) return;
    const { phase } = this.state;
    if (phase === 'ready') return this.start({ type: 'message', prompt });
    if (phase === 'starting' || (phase === 'running' && action === 'queue')) {
      this.state.queued = [...(this.state.queued ?? []), { type: action, prompt }];
      this.flush(false);
      return;
    }
    if (!this.client || !this.turnId || phase !== 'running') {
      this.post({ type: 'restore', prompts: [prompt] });
      throw new Error('The session is not ready. Your message is back in the editor.');
    }
    return this.steer(this.client, this.turnId, prompt);
  }

  private turnStarted(turnId: string) {
    this.turnId = turnId;
    this.state.phase = 'running';
    const waiting = this.state.queued;
    if (this.closed || !this.client || !waiting?.length) return;
    // Both the start response and the started event can supply the turn ID.
    this.state.queued = waiting.filter(entry => entry.type === 'queue');
    for (const { type, prompt } of waiting) {
      if (type === 'send') void this.steer(this.client, turnId, prompt);
    }
  }

  private async steer(client: Client, turnId: string, prompt: Prompt) {
    this.update({ ...prompt, type: 'user', status: 'sending' });
    this.flush(false);
    try {
      await client.call('turn/steer', {
        threadId: this.state.threadId, expectedTurnId: turnId,
        clientUserMessageId: prompt.id, input: this.input(prompt.text, prompt.images),
      });
      this.confirm(prompt);
      this.flush(false);
    } catch (error) {
      this.returnPrompt(prompt);
      this.fail(error);
    }
  }

  private confirm(prompt: Prompt) {
    if (this.items.get(prompt.id)?.status === 'sending') this.update({ ...prompt, type: 'user' });
  }

  private returnPrompt(prompt: Prompt) {
    if (this.items.get(prompt.id)?.status !== 'sending') return;
    this.items.delete(prompt.id);
    this.changes.delete(prompt.id);
    this.post({ type: 'restore', prompts: [prompt] });
  }

  unqueue() {
    const entry = this.state.queued?.at(-1);
    if (entry?.type !== 'queue') return;
    this.state.queued = this.state.queued?.slice(0, -1);
    this.post({ type: 'restore', prompts: [entry.prompt] });
    this.flush(false);
  }

  private restoreQueue() {
    if (!this.state.queued?.length) return;
    this.post({ type: 'restore', prompts: this.state.queued.map(entry => entry.prompt) });
    this.state.queued = [];
  }

  private startNext() {
    const [next, ...rest] = this.state.queued ?? [];
    if (!next) return this.flush(false);
    this.state.queued = rest;
    void this.start({ type: 'message', prompt: next.prompt });
  }

  private turnOptions() {
    const { model, effort, ide, serviceTier } = this.state;
    const context = ide && this.workspace.editorContext();
    return {
      model, effort, serviceTier,
      ...modeSettings(this.state),
      additionalContext: context ? { ide: { kind: 'untrusted', value: context } } : undefined,
    };
  }

  async start(action: { type: 'message'; prompt: Prompt } | { type: 'review'; target: ReviewTarget } |
    { type: 'compact' } | { type: 'goal'; objective: string }) {
    if (this.closed) return;
    if (this.state.phase !== 'ready') throw new Error('Wait for the current turn to finish.');
    if (!this.state.threadId && action.type === 'compact') throw new Error('Start a session before compacting.');
    this.state.phase = 'starting';
    this.state.error = undefined;
    if (action.type === 'message') this.update({ ...action.prompt, type: 'user', status: 'sending' });
    this.flush(false);
    try {
      const client = await this.workspace.open();
      if (this.closed) return;
      this.client = client;
      if (!this.state.threadId) {
        const result = await client.call('thread/start', this.threadOptions(permissionMode(this.state)));
        const { thread } = result;
        if (!thread?.id) throw new Error('Codex returned no thread ID.');
        if (this.closed) return this.unsubscribe(client, thread.id);
        this.state.threadId = thread.id;
        this.applySettings(result);
        this.state.title = action.type === 'message' ? preview(action.prompt.text)
          : action.type === 'goal' ? preview(action.objective) : 'Code review';
        this.flush(false);
      }
      const threadId = this.state.threadId!;
      if (action.type === 'compact') {
        await compactThread(client, threadId);
        return;
      }
      if (action.type === 'goal') {
        await client.call('thread/goal/set', { threadId, objective: action.objective, origin: 'user' });
        if (this.state.phase === 'starting') this.state.phase = 'ready';
        this.post({ type: 'notice', text: 'Goal set. Use /goal to pause or clear it.' });
        if (this.state.phase === 'ready') this.startNext();
        else this.flush(false);
        return;
      }
      this.starting = action.type === 'review' ? startReview(client, threadId, action.target)
        : client.call('turn/start', { threadId, clientUserMessageId: action.prompt.id,
          input: this.input(action.prompt.text, action.prompt.images), ...this.turnOptions() });
      const { turn } = await this.starting;
      if (this.state.phase === 'starting') this.turnStarted(turn.id);
      if (this.closed) return;
      if (action.type === 'message') this.confirm(action.prompt);
      this.flush(false);
    } catch (error) {
      this.restoreQueue();
      if (action.type === 'message') this.returnPrompt(action.prompt);
      if (this.state.phase === 'starting') this.state.phase = 'ready';
      this.fail(error);
    } finally {
      this.starting = undefined;
    }
  }

  async fork() {
    if (!this.client || !this.state.threadId || this.state.phase !== 'ready') throw new Error('Choose an idle chat to fork.');
    const { cwd, mode } = this.state;
    const access = retainedAccess(this.state.access);
    const { thread } = await this.client.call('thread/fork', {
      threadId: this.state.threadId, ...this.threadOptions(permissionMode({ mode, access })), excludeTurns: true,
    });
    if (!thread?.id || thread.id === this.state.threadId) throw new Error('Codex did not return a new thread.');
    return { cwd, threadId: thread.id, title: titleOf(thread), mode, access };
  }

  async interrupt() {
    if (!this.client || !this.turnId || this.state.phase !== 'running') return;
    this.state.phase = 'stopping';
    this.flush(false);
    try {
      const { threadId, goalActive } = this.state;
      await Promise.all([
        this.client.call('turn/interrupt', { threadId, turnId: this.turnId }),
        goalActive && this.client.call('thread/goal/set', { threadId, origin: 'user', status: 'paused' }),
      ]);
    } catch (error) {
      if (this.turnId) this.state.phase = 'running';
      if (this.closed) throw error;
      this.fail(error);
    }
  }

  async rename(name: string) {
    if (!this.client || !this.state.threadId) throw new Error('Send a first message before renaming the session.');
    await this.client.call('thread/name/set', { threadId: this.state.threadId, name });
    this.state.title = name;
    this.flush(false);
  }

  request(id: RpcId, method: string, p: Params) {
    if (!this.client) return;
    if (method === 'item/tool/requestUserInput') {
      const client = this.client;
      void this.workspace.ask(p).then(result => {
        if (client === this.client && !this.closed) client.reply(id, result);
      }).catch(error => {
        if (client === this.client) client.reject(id, String(error));
        this.fail(error);
      });
      return;
    }
    const prompt = approvalFor(id, method, p, this.items.get(p.itemId));
    if (!prompt) {
      this.client.reject(id, 'Unsupported or incomplete request ' + method);
      this.fail('Could not handle Codex request ' + method);
      return;
    }
    this.approvals.set(id, { prompt, permissions: p.permissions });
    this.flush(false);
  }

  decide(id: RpcId, decision: 'accept' | 'decline') {
    const pending = this.approvals.get(id);
    if (!this.client || !pending || (decision !== 'accept' && decision !== 'decline')) return;
    this.client.reply(id, pending.prompt.kind === 'permissions'
      ? { permissions: decision === 'accept' ? pending.permissions : {}, scope: 'turn' }
      : { decision });
    this.approvals.delete(id);
    this.flush(false);
  }

  notify(method: string, p: Params) {
    if (this.loadingEvents) {
      this.loadingEvents.push({ method, params: p });
      return;
    }
    switch (method) {
      case 'thread/goal/updated':
      case 'thread/goal/cleared':
        this.state.goalActive = p.goal?.status === 'active';
        break;
      case 'thread/tokenUsage/updated':
        this.state.tokens = p.tokenUsage.total.totalTokens;
        break;
      case 'thread/name/updated':
        if (p.threadName) this.state.title = p.threadName;
        break;
      case 'turn/started':
        this.turnStarted(p.turn.id);
        break;
      case 'item/started':
      case 'item/completed': {
        const item = message(p.item);
        if (item) this.update(item);
        return;
      }
      case 'item/agentMessage/delta':
      case 'item/plan/delta': {
        const previous = this.items.get(p.itemId);
        this.update({ id: p.itemId, type: method.includes('plan') ? 'plan' : 'assistant',
          text: (previous?.text ?? '') + p.delta });
        return;
      }
      case 'serverRequest/resolved':
        this.approvals.delete(p.requestId);
        break;
      case 'error':
        this.state.error = errorText(p.error.message);
        break;
      case 'turn/completed': {
        const turn = p.turn;
        if (this.turnId && this.turnId !== turn.id) return;
        this.approvals.clear();
        this.turnId = undefined;
        this.state.phase = 'ready';
        this.state.error = turn.status === 'failed' ? errorText(turn.error?.message ?? 'Turn failed') : undefined;
        if (turn.status === 'interrupted') this.update({ id: turn.id, type: 'notice', text: 'Stopped' });
        if (turn.status !== 'completed') this.restoreQueue();
        return this.startNext();
      }
      default: return;
    }
    this.flush(false);
  }

  private async unsubscribe(client: Client, threadId: string) {
    await client.call('thread/unsubscribe', { threadId });
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.workspace.sessions.delete(this);
    if (!this.client || !this.state.threadId) return;
    for (const id of this.approvals.keys()) this.decide(id, 'decline');
    const client = this.client;
    try {
      await this.starting;
      await this.interrupt();
    } finally {
      await this.unsubscribe(client, this.state.threadId);
    }
  }
}
