import type { RefObject, TargetedKeyboardEvent } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { slashMenu, type Command } from './composerCommands';
import { ControlIcon } from './icon';
import { permissionMode, type ModeSelection, type Submission, type ViewState } from './protocol';
import './composer.css';

export interface Attachment {
  id: string;
  url: string;
  path?: string;
}

export type { Command } from './composerCommands';

interface Props {
  state: ViewState;
  draft: string;
  setDraft: (text: string) => void;
  input: RefObject<HTMLTextAreaElement>;
  prompts: string[];
  images: Attachment[];
  pasteImages: (files: File[]) => void;
  removeImage: (id: string) => void;
  submit: (action: Submission['type']) => void;
  command: (name: Command) => void;
  selectMode: (value: ModeSelection) => void;
}

const modes = {
  auto: { label: 'Auto', detail: 'Work with the selected permissions' },
  plan: { label: 'Plan', detail: 'Discuss a plan without edits' },
  manual: { label: 'Ask for approval', short: 'Ask', detail: 'You review external access' },
  autoReview: { label: 'Approve for me', short: 'AI review', detail: 'AI reviews eligible requests' },
  full: { label: 'Full access', detail: 'Unrestricted files and network' },
  ask: { label: 'Ask before edits', short: 'Ask edits', detail: 'Ask you to approve file changes' },
  readOnly: { label: 'Read-only', detail: 'Inspect files without editing' },
} satisfies Record<ModeSelection, { label: string; short?: string; detail: string }>;

const menus = {
  permissions: { label: 'Permissions', options: ['manual', 'autoReview', 'full', 'ask', 'readOnly'] },
  collaboration: { label: 'Mode', options: ['auto', 'plan'] },
} as const;

function ModeMenu({ kind, state, input, selectMode }: Pick<Props, 'state' | 'input' | 'selectMode'> & { kind: keyof typeof menus }) {
  const permissions = kind === 'permissions';
  const plan = state.mode === 'plan';
  const current = permissions ? permissionMode(state) : plan ? 'plan' : 'auto';
  const menu = useRef<HTMLDivElement>(null);
  const running = state.phase === 'running';
  const ready = (state.phase === 'ready' || running) && !(permissions && plan);
  const { label, options } = menus[kind];
  const selected = modes[current];
  const title = label + ': ' + selected.label;

  function navigate(event: TargetedKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      menu.current!.hidePopover();
      if (event.key === 'Escape') {
        event.preventDefault();
        input.current?.focus();
      }
      return;
    }
    const rows = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = rows.findIndex(row => row === document.activeElement);
    const target: Record<string, number> = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    rows[(target[event.key] + rows.length) % rows.length].focus();
  }

  return <>
    <button class="mode" data-mode={current} aria-label={title} aria-haspopup="menu"
      disabled={!ready} title={permissions && plan ? 'Plan is read-only. Switch to Auto to change permissions.'
        : ready ? title + (running ? ' · applies from the next turn' : '') : 'Change settings once the session is ready'} popovertarget={kind}>
      <ControlIcon name={permissions ? 'manual' : current} />
      <span>{selected.label}</span>
      {'short' in selected && <span class="compact">{selected.short}</span>}
      <ControlIcon name="chevron" />
    </button>
    <div id={kind} class="mode-menu" popover="auto" ref={menu} onKeyDown={navigate}
      onToggle={event => {
        if (event.newState === 'open') menu.current!.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
      }}>
      <div class="picker-menu" role="menu" aria-label={label}>
        {options.map(value =>
          <button key={value} role="menuitemradio" aria-checked={current === value} tabIndex={-1}
            disabled={!ready} onClick={() => {
              menu.current!.hidePopover();
              input.current?.focus();
              if (current !== value) selectMode(value);
            }}>
            <ControlIcon name={value} />
            <span>{modes[value].label}<small>{modes[value].detail}</small></span>
            {current === value && <ControlIcon name="check" />}
          </button>)}
      </div>
    </div>
  </>;
}

export function Composer({ state, draft, setDraft, input, prompts, images, pasteImages, removeImage, submit, command, selectMode }: Props) {
  const { model, effort, mode, phase } = state;
  const running = phase === 'running';
  const busy = running || phase === 'starting';
  const plan = mode === 'plan';
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState(0);
  const [recall, setRecall] = useState<number>();
  const [confirmStop, setConfirmStop] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const menu = dismissed ? undefined : slashMenu(draft, state);
  const active = menu?.rows[selected] ?? menu?.rows[0];
  const sent = images.filter(image => image.path).length;
  const canSubmit = (phase === 'ready' || busy) && (!!draft.trim() || sent > 0) && sent === images.length;

  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.name, draft]);

  useEffect(() => {
    function toggleFocus(event: KeyboardEvent) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.code !== 'KeyY' ||
          event.isComposing || event.repeat) return;
      event.preventDefault();
      const field = input.current!;
      if (field === document.activeElement) field.blur();
      else field.focus();
    }
    window.addEventListener('keydown', toggleFocus);
    return () => window.removeEventListener('keydown', toggleFocus);
  }, [input]);

  useEffect(() => {
    if (!confirmStop) return;
    if (!running) return setConfirmStop(false);
    const timer = setTimeout(() => setConfirmStop(false), 2500);
    return () => clearTimeout(timer);
  }, [running, confirmStop]);

  function choose(name: Command) {
    if (menu) setDraft(menu.remaining);
    setDismissed(true);
    input.current?.focus();
    command(name);
  }

  function send(action: Submission['type']) {
    if (menu) {
      if (active) choose(active.command);
    } else if (canSubmit) submit(busy ? action : 'send');
  }

  function keyDown(event: TargetedKeyboardEvent<HTMLTextAreaElement>) {
    if (event.isComposing || event.keyCode === 229 || event.altKey) return;
    const { key, currentTarget: field, shiftKey, repeat } = event;
    const modified = event.ctrlKey || event.metaKey;
    const plain = !modified && !shiftKey;
    const arrow = key === 'ArrowUp' || key === 'ArrowDown';
    const delta = key === 'ArrowUp' ? -1 : 1;
    if (key !== 'Escape') setConfirmStop(false);
    if (menu && plain && key === 'Escape') {
      event.preventDefault();
      setDismissed(true);
    } else if (menu && plain && arrow) {
      event.preventDefault();
      const count = menu.rows.length;
      if (count) setSelected((selected + count + delta) % count);
    } else if ((key === 'Enter' && (!shiftKey || modified)) || (key === 'Tab' && plain && active)) {
      event.preventDefault();
      if (!repeat) send(modified ? 'queue' : 'send');
    } else if ((key === 'Tab' && shiftKey && !modified) ||
        (key === 'Backspace' && plain && plan && field.selectionEnd === 0)) {
      event.preventDefault();
      if (!repeat) command('plan');
    } else if (key === 'Escape' && plain && running && !state.approval) {
      event.preventDefault();
      if (!repeat) {
        if (confirmStop) command('stop');
        else setConfirmStop(true);
      }
    } else if (plain && arrow && field.selectionStart === draft.length && prompts.length) {
      const index = recall !== undefined && prompts[recall] === draft ? recall : prompts.length;
      if (index === prompts.length && (draft || delta > 0)) return;
      const next = index + delta < 0 ? prompts.length - 1 : index + delta;
      event.preventDefault();
      setRecall(next);
      setDismissed(true);
      setDraft(prompts[next] ?? '');
    }
  }

  return <>
    {confirmStop && <div class="progress" role="status">Press Esc again to stop</div>}
    <div class="composer">
      {menu && <div class="command-anchor">
        <div class="command-menu" id="commands" role="listbox" aria-label="Slash commands" ref={list}
          onMouseDown={event => event.preventDefault()}>
          {menu.rows.map(row => <button key={row.name} id={'command-' + row.name} role="option" tabIndex={-1}
            aria-selected={row === active} onClick={() => choose(row.command)}>
            <strong>/{row.name}</strong><span>{row.description}</span>
          </button>)}
          {!active && <div role="status">No matching command. Press Esc to use this text.</div>}
        </div>
      </div>}
      {images.length > 0 && <div class="attachments">
        {images.map(image => <div key={image.id} class={'thumb' + (image.path ? '' : ' pending')}>
          <img src={image.url} alt="Pasted image" />
          <button aria-label="Remove image" title="Remove image" onClick={() => removeImage(image.id)}>×</button>
        </div>)}
      </div>}
      <textarea aria-label="Message Codex"
        onPaste={event => {
          const files = Array.from(event.clipboardData?.files ?? []).filter(file => /^image\/(png|jpeg|gif|webp)$/.test(file.type));
          if (!files.length) return;
          event.preventDefault();
          pasteImages(files);
        }} rows={1} value={draft} ref={input}
        placeholder={busy ? 'Enter to send into the run · Ctrl/⌘+Enter to queue' : 'Alt+Y to focus or unfocus Codex'}
        aria-autocomplete="list" aria-controls={menu && 'commands'}
        aria-activedescendant={active && 'command-' + active.name}
        onBlur={() => setDismissed(true)} onFocus={() => setDismissed(false)} onKeyDown={keyDown}
        onBeforeInput={event => {
          const field = event.currentTarget;
          if (event.isComposing || event.inputType !== 'insertText' || (event.data !== '@' && event.data !== '$')) return;
          if (field.selectionStart !== field.value.length || !/(?:^|\s)$/.test(field.value)) return;
          event.preventDefault();
          command(event.data === '@' ? 'attach' : 'skills');
        }}
        onInput={event => {
          setRecall(undefined);
          setSelected(0);
          setDismissed(event.isComposing);
          setDraft(event.currentTarget.value);
        }} />
      <div class="controls">
        <button title="Insert file reference (@)" aria-label="Insert file reference" onClick={() => command('attach')}>
          <ControlIcon name="add" />
        </button>
        <button title="Slash commands (/)" aria-label="Slash commands" aria-expanded={!!menu}
          onMouseDown={event => event.preventDefault()} onClick={() => {
            input.current?.focus();
            setSelected(0);
            setDismissed(!!menu);
            if (!slashMenu(draft, state)) setDraft(draft + (draft && !/\s$/.test(draft) ? ' /' : '/'));
          }}>
          <ControlIcon name="slash" />
        </button>
        <button class="usage" title="Session and usage (/status)" aria-label="Session and usage"
          onClick={() => command('status')}><ControlIcon name="clock" /></button>
        <div class="model-pill" onMouseDown={event => event.preventDefault()}>
          <button aria-label="Model" aria-haspopup="dialog" title={model || 'Choose a model'}
            onClick={() => command('model')}>{model || 'Codex'}</button>
          <button class="effort" aria-label="Reasoning effort" aria-haspopup="dialog" title="Choose reasoning effort"
            onClick={() => command('reasoning')}>{effort || 'Default'}</button>
          {state.serviceTier === 'priority' && <button class="fast" title="Turn off Fast mode"
            onClick={() => command('fast')}>· Fast</button>}
        </div>
        {state.ide && <button class="ide" title="Turn off IDE context" onClick={() => command('ide')}>IDE</button>}
        <ModeMenu kind="permissions" state={state} input={input} selectMode={selectMode} />
        <ModeMenu kind="collaboration" state={state} input={input} selectMode={selectMode} />
        {running && <button class="send" title="Stop (Esc)" aria-label="Stop" onClick={() => command('stop')}>
          <ControlIcon name="stop" /></button>}
        {(!running || draft.trim() || sent > 0) && <button class="send" title={busy ? 'Send into the running task (Enter)' : 'Send (Enter)'}
          aria-label={busy ? 'Send into the running task' : 'Send'} disabled={menu ? !active : !canSubmit}
          onMouseDown={event => event.preventDefault()} onClick={() => send('send')}><ControlIcon name="send" /></button>}
      </div>
    </div>
  </>;
}
