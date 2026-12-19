import { render, type TargetedKeyboardEvent } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Message, type TranscriptItem } from './transcript';
import { retainedAccess, type Bookmark, type FromTab, type HistoryList, type PickerList, type Submission,
  type TabState, type ToTab, type ViewState } from './protocol';
import './view.css';
import './transcript.css';
import { Icon } from './icon';
import { Composer, type Attachment, type Command } from './composer';

declare function acquireVsCodeApi(): {
  getState(): (TabState & { draft?: string }) | undefined;
  setState(state: TabState & { draft: string }): void;
  postMessage(event: FromTab): void;
};

const vscode = acquireVsCodeApi();
const initial: ViewState = JSON.parse(decodeURIComponent(document.body.dataset.tab!));
const post = (event: FromTab) => vscode.postMessage(event);

const loadingHistory: HistoryList = { type: 'history', entries: [], more: false, busy: true };

function Picker({ list, select, dismiss }: {
  list: HistoryList | PickerList; select: (value: string) => void; dismiss: () => void;
}) {
  const picker = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const history = list.type === 'history';
  const id = history ? 'sessions' : 'choices';
  const title = history ? 'Search sessions' : list.kind === 'model' ? 'Choose a model' : 'Reasoning effort';
  const busy = history ? list.busy : !list.rows.length && !list.error;
  const words = query.trim().toLowerCase().split(/\s+/);
  const rows = !history ? list.rows : !visible ? [] : list.entries.filter(entry => {
    const title = entry.title.toLowerCase();
    return words.every(word => title.includes(word));
  }).map(entry => ({ value: entry.id, label: entry.title, description: '', current: false }));
  const index = Math.max(0, rows.findIndex(row => selected === undefined ? row.current : row.value === selected));
  const active = rows[index];
  const activeId = active && id + '-' + index;
  useLayoutEffect(() => {
    if (history) return;
    picker.current!.showPopover();
    choices.current!.focus();
  }, [history]);
  useLayoutEffect(() => {
    picker.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index, query, active?.value]);

  function choose(id: string) {
    picker.current!.hidePopover();
    select(id);
  }

  function navigate(event: TargetedKeyboardEvent<HTMLElement>) {
    if (event.isComposing) return;
    const { key } = event;
    if (!history && key === 'Tab') return picker.current!.hidePopover();
    if (!active) return;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      setSelected(rows[(index + (key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].value);
    } else if (!history && (key === 'Home' || key === 'End')) {
      event.preventDefault();
      setSelected(rows[key === 'Home' ? 0 : rows.length - 1].value);
    } else if (key === 'Enter' || (!history && key === ' ')) {
      event.preventDefault();
      choose(active.value);
    }
  }

  return <div ref={picker} id={history ? 'history' : 'settings'} popover="auto" role="dialog" aria-label={title}
    onBeforeToggle={event => {
      setVisible(event.newState === 'open');
      if (event.newState !== 'open') return dismiss();
      setQuery('');
      setSelected(undefined);
      if (history) post({ type: 'history', action: 'index' });
    }} onToggle={event => { if (event.newState === 'open') search.current?.focus(); }}>
    <div class="picker-menu">
      {history && <div class="row">
        <input ref={search} role="combobox" aria-label={title} placeholder={title}
          aria-expanded="true" aria-controls={id} aria-activedescendant={activeId}
          value={query} onInput={event => { setQuery(event.currentTarget.value); setSelected(undefined); }}
          onKeyDown={navigate} />
        <button title="Scan session files for missing history" aria-label="Refresh history" disabled={busy}
          onClick={() => post({ type: 'history', action: 'rescan' })}><Icon name="refresh" /></button>
      </div>}
      {!history && list.notice && <div role="status">{list.notice}</div>}
      {list.error && <div class="problem" role="alert">{list.error}</div>}
      {!rows.length && !list.error && <div role="status">
        {busy ? 'Loading…' : query ? 'No matches' : 'No sessions in this workspace'}
      </div>}
      <div ref={choices} id={id} role="listbox" aria-label={title} aria-busy={busy}
        tabIndex={history ? undefined : 0} aria-activedescendant={history ? undefined : activeId}
        onKeyDown={history ? undefined : navigate}>
        {rows.map(({ value, label, current, description }, i) => <button key={value} type="button" role="option" id={id + '-' + i}
          tabIndex={-1} aria-selected={i === index} aria-current={current} title={label} onClick={() => choose(value)}>
          {current && '✓ '}{label}{description && <span> · {description}</span>}
        </button>)}
      </div>
      {history && list.more && <button class="older" disabled={busy}
        onClick={() => post({ type: 'history', action: 'older' })}>Load older sessions</button>}
    </div>
  </div>;
}

function Bookmarks({ entries }: { entries: Bookmark[] }) {
  const menu = useRef<HTMLDivElement>(null);
  return <>
    <button title="Bookmarked responses" aria-label="Bookmarked responses" popovertarget="bookmarks">
      <Icon name="bookmark" />
    </button>
    <div id="bookmarks" ref={menu} popover="auto" role="dialog" aria-label="Bookmarked responses"
      onToggle={event => {
        if (event.newState === 'open') menu.current!.querySelector('button')?.focus();
      }}>
      <div class="picker-menu">
        <strong>Bookmarked responses</strong>
        <div class="bookmark-list" onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.jump'));
          const index = rows.findIndex(row => row.parentElement!.contains(document.activeElement));
          rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
        }}>
          {entries.map(({ id, label }) => <div class="row" key={id}>
            <button class="jump" title={label} onClick={() => {
              menu.current!.hidePopover();
              post({ type: 'jump', id });
            }}>{label}</button>
            <button title="Remove bookmark" aria-label={'Remove bookmark for ' + label}
              onClick={() => post({ type: 'unbookmark', id })}><Icon name="close" /></button>
          </div>)}
        </div>
      </div>
    </div>
  </>;
}

// A stable ref so the text is selected once on open, not again on every keystroke.
function selectAll(el: HTMLInputElement | null) {
  el?.select();
}

function App() {
  const [state, setState] = useState(initial);
  const [draft, setDraft] = useState(vscode.getState()?.draft ?? '');
  const [items, setItems] = useState(new Map<string, TranscriptItem>());
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const keepPosition = useRef<number>();
  const { cwd, title, threadId, phase, approval, error } = state;
  const ready = phase === 'ready';
  const [notice, setNotice] = useState('');
  const prompts = Array.from(items.values()).filter(item => item.type === 'user').map(item => item.text);
  const historyButton = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState(loadingHistory);
  const [choices, setChoices] = useState<PickerList>();
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const saved = new Set(bookmarks.map(entry => entry.id));
  const [copied, setCopied] = useState<string>();
  const [target, setTarget] = useState<string>();
  const [images, setImages] = useState<Attachment[]>([]);
  const [editing, setEditing] = useState<string>();

  useEffect(() => {
    let timer: number | undefined;
    function receive({ data }: MessageEvent<ToTab>) {
      switch (data.type) {
        case 'bookmarks': return setBookmarks(data.entries);
        case 'reveal': return setTarget(data.id);
        case 'copied':
          window.clearTimeout(timer);
          setCopied(data.id);
          timer = window.setTimeout(() => setCopied(undefined), 1600);
          return;
        case 'showHistory': return historyButton.current?.click();
        case 'history': return setHistory(data);
        case 'choices': return setChoices(open => open?.kind === data.kind ? data : open);
        case 'update':
          setState(data.state);
          if (!data.items.length && !data.reset && !data.state.queued?.length) return;
          setItems(previous => {
            const next = data.reset ? new Map() : new Map(previous);
            for (const { prompt } of data.state.queued ?? []) next.delete(prompt.id);
            for (const item of data.items) next.set(item.id, item);
            return next;
          });
          break;
        case 'imageSaved':
          return setImages(list => list.map(image => image.id === data.id ? { ...image, path: data.path } : image));
        case 'imageFailed': return setImages(list => list.filter(image => image.id !== data.id));
        case 'notice': return setNotice(data.text);
        case 'insert':
          setDraft(text => text + (text && !/\s$/.test(text) ? ' ' : '') + data.text);
          input.current?.focus();
          return;
        case 'restore':
          setItems(previous => {
            const next = new Map(previous);
            for (const prompt of data.prompts) next.delete(prompt.id);
            return next;
          });
          setDraft(text => [...data.prompts.map(prompt => prompt.text), text].filter(Boolean).join('\n\n'));
          input.current?.focus();
          return;
        case 'attach':
          setDraft(text => text + (text && !text.endsWith(' ') ? ' ' : '') +
            '@' + (/\s/.test(data.path) ? JSON.stringify(data.path) : data.path) + ' ');
          input.current?.focus();
      }
    }
    window.addEventListener('message', receive);
    post({ type: 'ready' });
    input.current?.focus();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
  }, []);

  useLayoutEffect(() => {
    const { model, effort, serviceTier, mode, access, ide } = state;
    vscode.setState({ cwd, title, threadId, draft, model, effort, serviceTier, mode, access: retainedAccess(access), ide });
  }, [cwd, title, threadId, draft, state.model, state.effort, state.serviceTier, state.mode, state.access, state.ide]);

  useLayoutEffect(() => {
    const node = list.current!;
    if (keepPosition.current !== undefined && phase !== 'loading') {
      node.scrollTop = node.scrollHeight - keepPosition.current;
      keepPosition.current = undefined;
    } else if (stick.current) node.scrollTop = node.scrollHeight;
  }, [items, phase, approval]);

  useLayoutEffect(() => {
    if (!target) return;
    const reply = document.getElementById('reply-' + target);
    if (!reply) return;
    stick.current = false;
    reply.scrollIntoView({ block: 'start' });
    reply.focus({ preventScroll: true });
    setTarget(undefined);
  }, [target, items]);

  function command(name: Command) {
    setNotice('');
    if (name === 'model' || name === 'reasoning') setChoices({ type: 'choices', kind: name, rows: [] });
    if (name === 'history') historyButton.current?.click();
    else post({ type: 'command', name });
  }

  function pasteImages(files: File[]) {
    for (const file of files.slice(0, Math.max(0, 10 - images.length))) {
      const id = crypto.randomUUID();
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        setImages(list => [...list, { id, url }]);
        post({ type: 'pasteImage', id, mime: file.type, data: url.slice(url.indexOf(',') + 1) });
      };
      reader.readAsDataURL(file);
    }
  }

  function submit(action: Submission['type']) {
    const attached = images.filter(image => image.path).map(image => image.path!);
    if (!draft.trim() && !attached.length) return;
    const prompt = { id: crypto.randomUUID(), text: draft, ...(attached.length && { images: attached }) };
    setNotice('');
    stick.current = true;
    setDraft('');
    setImages([]);
    const label = attached.length ? '[' + attached.length + (attached.length > 1 ? ' images]' : ' image]') : '';
    setItems(previous => new Map(previous).set(prompt.id, { id: prompt.id, type: 'user', status: 'sending',
      text: [draft, label].filter(Boolean).join('\n') }));
    post({ type: action, prompt });
    input.current?.focus();
  }

  const status = { loading: 'Loading conversation', configuring: 'Updating permissions', starting: 'Starting Codex', running: 'Working',
    disconnected: 'Disconnected', stopping: 'Stopping', ready: '' }[phase];
  return <div class="layout">
    <header>
      {editing === undefined
        ? <button class="title" disabled={!threadId} title={threadId ? title + '\nClick to rename' : title}
            onClick={() => setEditing(title)}>{title}</button>
        : <input class="title-edit" aria-label="Session name" value={editing} maxLength={200} ref={selectAll}
            onInput={event => setEditing(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.preventDefault(); setEditing(undefined); input.current?.focus(); }
              else if (event.key === 'Enter') {
                event.preventDefault();
                const next = editing.trim();
                if (next && next !== title) post({ type: 'rename', title: next });
                setEditing(undefined);
                input.current?.focus();
              }
            }}
            onBlur={() => setEditing(undefined)} />}
      {state.goalActive && <button onClick={() => command('goal')} title="Pause or clear the goal">Goal active</button>}
      {bookmarks.length > 0 && <Bookmarks entries={bookmarks} />}
      <button title="Session history" aria-label="Session history" ref={historyButton} popovertarget="history"><Icon name="history" /></button>
      <button title="New Codex tab" aria-label="New Codex tab" onClick={() => command('new')}><Icon name="new" /></button>
    </header>
    <main ref={list} onScroll={event => {
      const el = event.currentTarget;
      stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 50;
    }}>
      {!items.size && ready && !threadId ? <div class="empty">
        <h1><Icon name="mark" />oh-my-codex</h1>
        <p>What would you like to work on?</p>
        <button popovertarget="history"><Icon name="history" />Open session history</button>
      </div> : <div class="transcript">
        {state.older && <button class="older" disabled={!ready} onClick={() => {
          const el = list.current!;
          keepPosition.current = el.scrollHeight - el.scrollTop;
          post({ type: 'older' });
        }}>Load earlier messages</button>}
        {Array.from(items.values(), item => <Message key={item.id} item={item} post={post}
          bookmarked={saved.has(item.id)} copied={copied === item.id} />)}
        {state.queued?.map(({ type, prompt }, index, entries) => <div key={prompt.id} class="message user waiting">
          {prompt.text}<div class="delivery" role="status">{type === 'queue' ? 'Queued' : 'Sending…'}
            {type === 'queue' && index === entries.length - 1 && <button onClick={() => command('unqueue')}>Edit</button>}
          </div>
        </div>)}
      </div>}
    </main>
    <Picker list={history} dismiss={() => setHistory(loadingHistory)} select={id => {
      const empty = ready && !threadId && !draft && !items.size;
      post({ type: 'open', id, target: empty ? 'current' : 'new' });
      input.current?.focus();
    }} />
    <footer>
      <div>
        {error && <div role="alert" class="problem">{error}
          {phase === 'disconnected' && <button onClick={() => post({ type: 'retry' })}>Reconnect</button>}
        </div>}
        {approval ? <section class="approval">
          <strong>{approval.title}</strong>
          <pre>{approval.detail}</pre>
          <div class="row">
            <button class="primary" onClick={() => post({ type: 'decide', id: approval.id, decision: 'accept' })}>Allow</button>
            <button onClick={() => post({ type: 'decide', id: approval.id, decision: 'decline' })}>Decline</button>
          </div>
        </section> : status && <div class="progress" role="status">
          {phase !== 'disconnected' && <i />}{status}
        </div>}
        {notice && <section class="notice" role="status">
          <button aria-label="Dismiss" onClick={() => setNotice('')}>×</button>{notice}
        </section>}
      </div>
      <Composer state={state} draft={draft} setDraft={setDraft} prompts={prompts} input={input}
        images={images} pasteImages={pasteImages} removeImage={id => setImages(list => list.filter(image => image.id !== id))}
        submit={submit} command={command} selectMode={value => post({ type: 'selectMode', value })} />
      {choices && <Picker key={choices.kind} list={choices} dismiss={() => {
        setChoices(undefined);
        input.current?.focus();
      }} select={value => post({ type: 'choose', kind: choices.kind, value })} />}
    </footer>
  </div>;
}

render(<App />, document.body);
