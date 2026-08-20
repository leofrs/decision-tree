import type { ReactNode } from 'react';
import { decodeLabelEntities } from '../data/flow';

type MarkTag = 'strong' | 'em' | 'u' | 's' | 'code' | 'small' | 'mark' | 'sub' | 'sup' | 'span';

const allowedTags: Record<string, MarkTag> = {
  b: 'strong',
  strong: 'strong',
  i: 'em',
  em: 'em',
  u: 'u',
  s: 's',
  del: 's',
  code: 'code',
  small: 'small',
  mark: 'mark',
  sub: 'sub',
  sup: 'sup',
  span: 'span',
};

function renderMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_)/g);
  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={key}>{part.slice(1, -1)}</code>;
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    return part ? <span key={key}>{part}</span> : null;
  });
}

function wrapMarks(content: ReactNode[], marks: MarkTag[], key: string) {
  return marks.reduceRight<ReactNode>((children, mark, index) => {
    const Tag = mark;
    return <Tag key={`${key}-mark-${index}`}>{children}</Tag>;
  }, <>{content}</>);
}

/**
 * Mermaid labels commonly use <br>, <b> and a few inline tags. The tags are
 * parsed into React elements instead of being injected as HTML, so arbitrary
 * attributes and scripts remain inert text.
 */
export function RichLabel({ value, className }: { value: string; className?: string }) {
  const result: ReactNode[] = [];
  const tagPattern = /<\s*(\/?)\s*([a-z][a-z0-9-]*)(?:\s+[^>]*)?\s*(\/?)\s*>/gi;
  const marks: MarkTag[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let tokenIndex = 0;

  const appendText = (text: string) => {
    if (!text) return;
    result.push(
      <span key={`text-${tokenIndex}`}>
        {wrapMarks(renderMarkdown(decodeLabelEntities(text), `markdown-${tokenIndex}`), marks, `text-${tokenIndex}`)}
      </span>,
    );
    tokenIndex += 1;
  };

  while ((match = tagPattern.exec(value)) !== null) {
    appendText(value.slice(cursor, match.index));
    const closing = Boolean(match[1]);
    const name = match[2].toLowerCase();
    const selfClosing = Boolean(match[3]);
    cursor = match.index + match[0].length;

    if (name === 'br') {
      result.push(<br key={`break-${tokenIndex}`} />);
      tokenIndex += 1;
      continue;
    }

    const mappedTag = allowedTags[name];
    if (!mappedTag) {
      appendText(match[0]);
      continue;
    }
    if (closing) {
      const index = marks.lastIndexOf(mappedTag);
      if (index >= 0) marks.splice(index, 1);
    } else if (!selfClosing) {
      marks.push(mappedTag);
    }
  }
  appendText(value.slice(cursor));

  return <span className={className}>{result}</span>;
}
