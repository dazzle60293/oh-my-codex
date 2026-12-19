import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import type { RefObject } from 'preact';
import { useMemo, useRef } from 'preact/hooks';
import { Icon } from './icon';
import type { FromTab } from './protocol';

export interface TranscriptItem {
  id: string;
  type: 'user' | 'assistant' | 'plan' | 'command' | 'edit' | 'tool' | 'notice' | 'error';
  text: string;
  detail?: string;
  status?: string;
}

function literal(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const markdown = new Marked({
  renderer: {
    html: ({ text }) => literal(text),
    image: ({ text }) => literal(text),
    link({ tokens }) {
      return this.parser.parseInline(tokens);
    },
    checkbox: ({ checked }) => checked ? '☑ ' : '☐ ',
  },
});

function Markdown({ text, body }: { text: string; body: RefObject<HTMLDivElement> }) {
  const html = useMemo(() => DOMPurify.sanitize(markdown.parse(text, { async: false }), {
    ALLOWED_TAGS: [
      'p', 'br', 'strong', 'em', 'del', 'blockquote', 'hr', 'pre', 'code',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li',
      'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ],
    ALLOWED_ATTR: [],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  }), [text]);
  return <div class="markdown" ref={body} dangerouslySetInnerHTML={{ __html: html }} />;
}

const actions = { command: 'Command', edit: 'Edit', tool: 'Tool' };

interface MessageProps {
  item: TranscriptItem;
  bookmarked: boolean;
  copied: boolean;
  post: (action: FromTab) => void;
}

export function Message({ item, bookmarked, copied, post }: MessageProps) {
  const body = useRef<HTMLDivElement>(null);
  const { type, text, status, detail } = item;
  const className = `message ${type}`;
  if (type === 'user' && status === 'sending') {
    return <div class="message user waiting">{text}<div class="delivery" role="status">Sending…</div></div>;
  }
  if (type === 'assistant' || type === 'plan') {
    const copyLabel = copied ? 'Copied' : 'Copy response';
    const bookmarkLabel = bookmarked ? 'Remove bookmark' : 'Bookmark response';
    return (
      <div class={className} id={'reply-' + item.id} tabIndex={-1}>
        {type === 'plan' && <strong class="plan-label">Plan</strong>}
        <Markdown text={text} body={body} />
        {text.trim() && <div class="reply-actions">
          <button title={copyLabel} aria-label={copyLabel} class={copied ? 'copied' : ''}
            onClick={() => post({ type: 'copy', id: item.id })}>
            <Icon name={copied ? 'check' : 'copy'} />
          </button>
          <button title={bookmarkLabel} aria-label={bookmarkLabel} aria-pressed={bookmarked}
            onClick={() => {
              if (bookmarked) return post({ type: 'unbookmark', id: item.id });
              const label = body.current!.innerText.trim().replace(/\s+/g, ' ').slice(0, 100);
              post({ type: 'bookmark', id: item.id, label });
            }}>
            <Icon name="bookmark" />
          </button>
          <span role="status">{copied && 'Copied'}</span>
        </div>}
      </div>
    );
  }
  if (type === 'command' || type === 'edit' || type === 'tool') {
    return (
      <details class={className} data-status={status}>
        <summary>
          <span>{actions[type]}</span>
          <span class="subject" title={text}>{text}</span>
          {status && <span class="status">{status === 'inProgress' ? 'Running' : status}</span>}
        </summary>
        {detail && <pre>{detail}</pre>}
      </details>
    );
  }
  return <div class={className} role={type === 'error' ? 'alert' : undefined}>{text}</div>;
}
