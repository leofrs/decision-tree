import { MarkerType, type Edge, type Node } from '@xyflow/react';

export type FlowCategory =
  | 'startEnd'
  | 'primary'
  | 'decision'
  | 'alternative'
  | 'async'
  | 'error'
  | 'generic';

export type FlowRouteId =
  | 'all'
  | 'happy'
  | 'error'
  | 'alternative'
  | 'async';

export type FlowDirection = 'TB' | 'TD' | 'BT' | 'LR' | 'RL';

export type FlowNodeShape =
  | 'rectangle'
  | 'rounded'
  | 'stadium'
  | 'diamond'
  | 'hexagon'
  | 'cylinder'
  | 'circle'
  | 'doubleCircle'
  | 'subroutine'
  | 'parallelogram'
  | 'trapezoid'
  | 'inverseTrapezoid'
  | 'asymmetric'
  | 'document'
  | 'delay'
  | 'card'
  | 'cloud'
  | 'leanRight'
  | 'leanLeft';

export type FlowStyle = Record<string, string | number>;

export type FlowNodeData = {
  /** The original Mermaid label. It is kept for search, details and tooltips. */
  label: string;
  /** The prefix displayed as the node code, when a prefix is present. */
  code: string;
  /** Plain-text title used by search and assistive technologies. */
  title: string;
  /** The same title with safe Mermaid HTML/markdown markup preserved. */
  richTitle: string;
  category: FlowCategory;
  shape: FlowNodeShape;
  classes: string[];
  subgraphIds: string[];
  subgraphLabels: string[];
  style?: FlowStyle;
  link?: string;
  tooltip?: string;
};

export type FlowNode = Node<FlowNodeData, 'flowNode'>;

export type FlowMarker = 'arrow' | 'circle' | 'cross';

export type FlowEdgeData = {
  label?: string;
  telemetry?: boolean;
  lineStyle?: 'solid' | 'dotted' | 'thick' | 'invisible';
  markerStart?: FlowMarker;
  markerEnd?: FlowMarker;
  edgeId?: string;
};

export type FlowEdge = Edge<FlowEdgeData>;

export type FlowSubgraph = {
  id: string;
  label: string;
  parentId?: string;
  nodeIds: string[];
  direction?: FlowDirection;
  classes: string[];
  style?: FlowStyle;
};

export type FlowProject = {
  id: string;
  name: string;
  mermaidSource: string;
};

export type FlowGraph = {
  nodes: FlowNode[];
  edges: FlowEdge[];
  direction?: FlowDirection;
  subgraphs?: FlowSubgraph[];
};

export class FlowParseError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(line > 0 ? `Linha ${line}: ${message}` : message);
    this.name = 'FlowParseError';
    this.line = line;
  }
}

export function createFlowProject(id: string, name: string): FlowProject {
  return { id, name: name.trim(), mermaidSource: '' };
}

/**
 * The application gives known prefixes a semantic color, but Mermaid itself
 * does not require a naming convention. Unknown IDs therefore remain valid
 * and are rendered as generic nodes.
 */
export function categoryFromId(id: string): FlowCategory | null {
  const normalized = id.toUpperCase();
  if (normalized === 'START' || normalized === 'END') return 'startEnd';
  if (normalized.startsWith('FP')) return 'primary';
  if (normalized.startsWith('GD')) return 'decision';
  if (normalized.startsWith('FA') || normalized.startsWith('EC')) return 'alternative';
  if (normalized.startsWith('FS') || normalized.startsWith('FT')) return 'async';
  if (normalized.startsWith('ER')) return 'error';
  return null;
}

function decodeHtmlEntities(value: string) {
  const namedEntities: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };

  return value.replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi, (entity, body: string) => {
    const normalized = body.toLowerCase();
    if (namedEntities[normalized]) return namedEntities[normalized];
    const codePoint = normalized.startsWith('#x')
      ? Number.parseInt(normalized.slice(2), 16)
      : Number.parseInt(normalized.slice(1), 10);
    return Number.isNaN(codePoint) || codePoint < 0 || codePoint > 0x10ffff
      ? entity
      : String.fromCodePoint(codePoint);
  });
}

export function decodeLabelEntities(value: string) {
  return decodeHtmlEntities(value);
}

/** Convert Mermaid's safe label markup to the value used for search and a11y. */
export function labelToPlainText(label: string) {
  return decodeHtmlEntities(
    label
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, '$1')
      .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1'),
  ).trim();
}

function isQuoteStart(value: string, index: number, character: string) {
  if (character === '`') return true;
  const previous = value[index - 1];
  return index === 0 || !previous || /[\s([{=:,|]/.test(previous);
}

function splitLabel(id: string, label: string) {
  const separator = label.indexOf(':');
  const richTitle =
    separator >= 0 && id !== 'START' && id !== 'END'
      ? label.slice(separator + 1).trim() || label
      : label;

  return separator >= 0 && id !== 'START' && id !== 'END'
    ? {
        code: label.slice(0, separator).trim() || id,
        title: labelToPlainText(richTitle),
        richTitle,
      }
    : { code: id, title: labelToPlainText(richTitle), richTitle };
}

function stripMermaidComment(line: string) {
  let quote = '';
  let escaped = false;
  for (let index = 0; index < line.length - 1; index += 1) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if ((character === '"' || character === "'" || character === '`') && isQuoteStart(line, index, character)) {
      quote = character;
      continue;
    }
    if (!quote && character === '%' && line[index + 1] === '%') {
      return line.slice(0, index);
    }
  }
  return line;
}

function splitStatements(line: string) {
  const statements: string[] = [];
  let start = 0;
  const closers: string[] = [];
  const closerFor: Record<string, string> = { '[': ']', '(': ')', '{': '}' };
  let quote = '';
  let escaped = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if ((character === '"' || character === "'" || character === '`') && isQuoteStart(line, index, character)) {
      quote = character;
      continue;
    }
    if (closerFor[character]) closers.push(closerFor[character]);
    else if (closers.at(-1) === character) closers.pop();
    else if (character === ';' && closers.length === 0) {
      statements.push(line.slice(start, index));
      start = index + 1;
    }
  }

  statements.push(line.slice(start));
  return statements;
}

function splitOutside(value: string, delimiter: string) {
  const parts: string[] = [];
  let start = 0;
  let quote = '';
  let escaped = false;
  let depth = 0;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if ((character === '"' || character === "'" || character === '`') && isQuoteStart(value, index, character)) {
      quote = character;
      continue;
    }
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) depth = Math.max(0, depth - 1);
    else if (character === delimiter && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }

  parts.push(value.slice(start));
  return parts;
}

function findClosing(input: string, opening: string, closing: string) {
  const nestedCharacter = opening.at(-1);
  const canNest = nestedCharacter !== undefined && '[({'.includes(nestedCharacter);
  let nested = 0;
  let quote = '';
  let escaped = false;

  for (let index = opening.length; index < input.length; index += 1) {
    const character = input[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if ((character === '"' || character === "'" || character === '`') && isQuoteStart(input, index, character)) {
      quote = character;
      continue;
    }
    if (canNest && character === nestedCharacter) {
      nested += 1;
      continue;
    }
    if (input.startsWith(closing, index)) {
      if (nested === 0) return index;
      nested -= 1;
      index += closing.length - 1;
    }
  }
  return -1;
}

function unquote(value: string) {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed.at(-1);
    if ((first === '"' || first === "'" || first === '`') && last === first) {
      return trimmed.slice(1, -1).replace(/\\(["'`\\|])/g, '$1');
    }
  }
  return trimmed;
}

function normalizeShapeName(value: string | undefined): FlowNodeShape {
  const normalized = unquote(value ?? '').toLowerCase().replace(/[_\s]/g, '-');
  const aliases: Record<string, FlowNodeShape> = {
    rect: 'rectangle',
    rectangle: 'rectangle',
    rounded: 'rounded',
    round: 'rounded',
    stadium: 'stadium',
    pill: 'stadium',
    diamond: 'diamond',
    rhombus: 'diamond',
    hexagon: 'hexagon',
    hex: 'hexagon',
    cylinder: 'cylinder',
    database: 'cylinder',
    'lined-cylinder': 'cylinder',
    'lin-cyl': 'cylinder',
    circle: 'circle',
    event: 'circle',
    'cross-circ': 'circle',
    doublecircle: 'doubleCircle',
    'double-circle': 'doubleCircle',
    subroutine: 'subroutine',
    processes: 'subroutine',
    procs: 'subroutine',
    fork: 'subroutine',
    parallelogram: 'parallelogram',
    trapezoid: 'trapezoid',
    'inverse-trapezoid': 'inverseTrapezoid',
    'inv-trapezoid': 'inverseTrapezoid',
    asymmetric: 'asymmetric',
    document: 'document',
    docs: 'document',
    'manual-file': 'document',
    'tagged-document': 'document',
    delay: 'delay',
    card: 'card',
    cloud: 'cloud',
    comment: 'cloud',
    bang: 'asymmetric',
    stop: 'stadium',
    start: 'stadium',
    smile: 'stadium',
    'trap-b': 'trapezoid',
    'trap-t': 'inverseTrapezoid',
    'stored-data': 'cylinder',
    summary: 'diamond',
    hourglass: 'diamond',
    'lean-right': 'leanRight',
    'lean-left': 'leanLeft',
  };
  return aliases[normalized] ?? 'rectangle';
}

type NodeReference = {
  id: string;
  label?: string;
  shape?: FlowNodeShape;
  classes: string[];
  rest: string;
};

type ShapePair = {
  opening: string;
  closing: string;
  shape: FlowNodeShape;
};

const shapePairs: ShapePair[] = [
  { opening: '([', closing: '])', shape: 'stadium' },
  { opening: '[[', closing: ']]', shape: 'subroutine' },
  { opening: '[(', closing: ')]', shape: 'cylinder' },
  { opening: '((', closing: '))', shape: 'circle' },
  { opening: '{{', closing: '}}', shape: 'hexagon' },
  { opening: '[/', closing: '/]', shape: 'parallelogram' },
  { opening: '[/', closing: '\\]', shape: 'trapezoid' },
  { opening: '[\\', closing: '/]', shape: 'inverseTrapezoid' },
  { opening: '[\\', closing: '\\]', shape: 'leanLeft' },
  { opening: '>', closing: ']', shape: 'asymmetric' },
  { opening: '[', closing: ']', shape: 'rectangle' },
  { opening: '(', closing: ')', shape: 'rounded' },
  { opening: '{', closing: '}', shape: 'diamond' },
];

function parseExpandedNodeDefinition(input: string, line: number) {
  if (!input.startsWith('@{')) return null;
  const closingIndex = findClosing(input, '@{', '}');
  if (closingIndex < 0) {
    throw new FlowParseError(line, 'a definição expandida do nó não foi fechada.');
  }

  const properties = new Map<string, string>();
  splitOutside(input.slice(2, closingIndex), ',').forEach((part) => {
    const separator = part.indexOf(':');
    if (separator < 0) return;
    properties.set(part.slice(0, separator).trim().toLowerCase(), part.slice(separator + 1).trim());
  });

  const rawLabel = properties.get('label') ?? properties.get('text');
  return {
    label: rawLabel === undefined ? undefined : unquote(rawLabel),
    shape: properties.has('shape') ? normalizeShapeName(properties.get('shape')) : undefined,
    rest: input.slice(closingIndex + 1),
  };
}

function parseNodeReference(input: string, line: number): NodeReference {
  const match = input.trimStart().match(/^([A-Za-z_][A-Za-z0-9_-]*)/);
  if (!match) throw new FlowParseError(line, 'era esperado um ID de nó válido.');

  const id = match[1];
  let rest = input.trimStart().slice(match[0].length).trimStart();
  const expanded = parseExpandedNodeDefinition(rest, line);
  if (expanded) {
    return {
      id,
      label: expanded.label,
      shape: expanded.shape,
      classes: [],
      rest: expanded.rest,
    };
  }

  const shape = shapePairs.find(
    (candidate) =>
      rest.startsWith(candidate.opening) &&
      findClosing(rest, candidate.opening, candidate.closing) >= 0,
  );
  if (!shape) {
    const unclosedShape = shapePairs.find((candidate) => rest.startsWith(candidate.opening));
    if (unclosedShape) {
      throw new FlowParseError(line, `a declaração do nó ${id} não foi fechada.`);
    }
    return { id, classes: [], rest };
  }

  const closingIndex = findClosing(rest, shape.opening, shape.closing);
  if (closingIndex < 0) {
    throw new FlowParseError(line, `a declaração do nó ${id} não foi fechada.`);
  }

  const rawLabel = rest.slice(shape.opening.length, closingIndex);
  const label = unquote(rawLabel.trim()) || id;
  rest = rest.slice(closingIndex + shape.closing.length);
  return { id, label, shape: shape.shape, classes: [], rest };
}

function parseNodeGroup(input: string, line: number) {
  const references: NodeReference[] = [];
  let rest = input.trimStart();

  while (rest) {
    const reference = parseNodeReference(rest, line);
    rest = reference.rest.trimStart();
    const classes = [...reference.classes];
    while (rest.startsWith(':::')) {
      const classMatch = rest.match(/^:::([A-Za-z_][A-Za-z0-9_-]*)/);
      if (!classMatch) break;
      classes.push(classMatch[1]);
      rest = rest.slice(classMatch[0].length).trimStart();
    }
    references.push({ ...reference, classes });
    if (!rest.startsWith('&')) break;
    rest = rest.slice(1).trimStart();
  }

  return { references, rest };
}

type ParsedArrow = {
  label?: string;
  telemetry: boolean;
  lineStyle: 'solid' | 'dotted' | 'thick' | 'invisible';
  markerStart?: FlowMarker;
  markerEnd?: FlowMarker;
  edgeId?: string;
  rest: string;
};

function readPipeLabel(input: string, line: number) {
  let escaped = false;
  let quote = '';
  for (let index = 1; index < input.length; index += 1) {
    const character = input[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if ((character === '"' || character === "'" || character === '`') && isQuoteStart(input, index, character)) {
      quote = character;
      continue;
    }
    if (character !== '|') continue;
    const rawLabel = input.slice(1, index).trim();
    return {
      label: rawLabel ? unquote(rawLabel) : undefined,
      rest: input.slice(index + 1),
    };
  }
  throw new FlowParseError(line, 'o rótulo da conexão não foi fechado com |.');
}

const edgeDefinitions: Array<{
  token: string;
  lineStyle: ParsedArrow['lineStyle'];
  markerStart?: FlowMarker;
  markerEnd?: FlowMarker;
  telemetry?: boolean;
}> = [
  { token: '<-->', lineStyle: 'solid', markerStart: 'arrow', markerEnd: 'arrow' },
  { token: '<-.->', lineStyle: 'dotted', markerStart: 'arrow', markerEnd: 'arrow', telemetry: true },
  { token: 'o-->', lineStyle: 'solid', markerStart: 'circle', markerEnd: 'arrow' },
  { token: 'x-->', lineStyle: 'solid', markerStart: 'cross', markerEnd: 'arrow' },
  { token: '-..->', lineStyle: 'dotted', markerEnd: 'arrow', telemetry: true },
  { token: '-.->', lineStyle: 'dotted', markerEnd: 'arrow', telemetry: true },
  { token: '==>', lineStyle: 'thick', markerEnd: 'arrow' },
  { token: '-->', lineStyle: 'solid', markerEnd: 'arrow' },
  { token: '--x', lineStyle: 'solid', markerEnd: 'cross' },
  { token: '--o', lineStyle: 'solid', markerEnd: 'circle' },
  { token: '<--', lineStyle: 'solid', markerStart: 'arrow' },
  { token: '===', lineStyle: 'thick' },
  { token: '---', lineStyle: 'solid' },
  { token: '-.-', lineStyle: 'dotted', telemetry: true },
  { token: '~~~', lineStyle: 'invisible' },
];

function parseArrow(input: string, line: number): ParsedArrow {
  let rest = input.trimStart();
  let edgeId: string | undefined;
  const edgeIdMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_-]*)@(?=[<ox=-])/);
  if (edgeIdMatch) {
    edgeId = edgeIdMatch[1];
    rest = rest.slice(edgeIdMatch[0].length);
  }

  const labelledArrowPatterns: Array<{
    expression: RegExp;
    lineStyle: ParsedArrow['lineStyle'];
    telemetry?: boolean;
  }> = [
    { expression: /^--\s+(.+?)\s+-->/, lineStyle: 'solid' },
    { expression: /^-\.\s+(.+?)\s+\.->/, lineStyle: 'dotted', telemetry: true },
    { expression: /^==\s+(.+?)\s+==>/, lineStyle: 'thick' },
  ];
  for (const pattern of labelledArrowPatterns) {
    const match = rest.match(pattern.expression);
    if (!match) continue;
    return {
      label: unquote(match[1].trim()),
      telemetry: Boolean(pattern.telemetry),
      lineStyle: pattern.lineStyle,
      markerEnd: 'arrow',
      edgeId,
      rest: rest.slice(match[0].length),
    };
  }

  const definition = edgeDefinitions.find((candidate) => rest.startsWith(candidate.token));
  if (!definition) {
    throw new FlowParseError(
      line,
      'conexão não suportada; use uma seta Mermaid como -->, -.->, ==>, --- ou ~~~.',
    );
  }

  rest = rest.slice(definition.token.length);
  let label: string | undefined;
  if (rest.startsWith('|')) {
    const pipe = readPipeLabel(rest, line);
    label = pipe.label;
    rest = pipe.rest;
  }

  return {
    label,
    telemetry: Boolean(definition.telemetry),
    lineStyle: definition.lineStyle,
    markerStart: definition.markerStart,
    markerEnd: definition.markerEnd,
    edgeId,
    rest,
  };
}

const styleAliases: Record<string, string> = {
  fill: 'fill',
  color: 'color',
  stroke: 'stroke',
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  opacity: 'opacity',
  'fill-opacity': 'fillOpacity',
  'stroke-opacity': 'strokeOpacity',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'font-family': 'fontFamily',
};

function safeStyleValue(value: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240) return null;
  if (/[<>;]/.test(normalized)) return null;
  if (/url\s*\(|javascript\s*:|expression\s*\(/i.test(normalized)) return null;
  return normalized;
}

function parseStyleDeclarations(rawStyle: string) {
  const style: FlowStyle = {};
  splitOutside(rawStyle, ',').forEach((declaration) => {
    const separator = declaration.indexOf(':');
    if (separator < 0) return;
    const rawKey = declaration.slice(0, separator).trim().toLowerCase();
    const key = styleAliases[rawKey];
    if (!key) return;
    const value = safeStyleValue(declaration.slice(separator + 1));
    if (value === null) return;
    if (['strokeWidth', 'opacity', 'fillOpacity', 'strokeOpacity', 'fontSize', 'fontWeight'].includes(key)) {
      const numericValue = Number.parseFloat(value);
      if (!Number.isNaN(numericValue)) style[key] = numericValue;
      return;
    }
    style[key] = value;
  });
  return style;
}

function mergeStyles(...styles: Array<FlowStyle | undefined>) {
  const merged: FlowStyle = {};
  styles.forEach((style) => {
    if (style) Object.assign(merged, style);
  });
  return merged;
}

function edgeCssStyle(style: FlowStyle | undefined) {
  if (!style) return {};
  const css: Record<string, string | number> = {};
  ['stroke', 'strokeWidth', 'strokeDasharray', 'opacity', 'strokeLinecap', 'strokeLinejoin', 'strokeOpacity']
    .forEach((key) => {
      if (style[key] !== undefined) css[key] = style[key];
    });
  return css;
}

function defaultEdgeStyle(lineStyle: ParsedArrow['lineStyle']) {
  if (lineStyle === 'invisible') return { opacity: 0 };
  if (lineStyle === 'dotted') return { strokeDasharray: '7 5', strokeWidth: 1.6 };
  if (lineStyle === 'thick') return { strokeWidth: 3.2 };
  return { strokeWidth: 1.8 };
}

function createNode(
  id: string,
  label: string,
  shape: FlowNodeShape | undefined,
): FlowNode {
  const category = categoryFromId(id) ?? 'generic';
  const display = splitLabel(id, label);
  const defaultShape = category === 'decision' ? 'diamond' : category === 'startEnd' ? 'stadium' : 'rectangle';
  return {
    id,
    type: 'flowNode',
    position: { x: 0, y: 0 },
    data: {
      label,
      ...display,
      category,
      shape: shape ?? defaultShape,
      classes: [],
      subgraphIds: [],
      subgraphLabels: [],
    },
    ariaLabel: display.title || id,
  };
}

function parseSubgraphDeclaration(content: string, line: number, index: number) {
  const raw = content.replace(/^subgraph\s+/i, '').trim();
  if (!raw) throw new FlowParseError(line, 'o subgraph precisa de um título ou ID.');

  if (/^["'`]/.test(raw)) {
    const title = labelToPlainText(unquote(raw)) || `Subgraph ${index}`;
    return {
      id: `subgraph-${index}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
      label: title,
    };
  }

  const reference = parseNodeReference(raw, line);
  if (reference.label && !reference.rest.trim()) {
    return { id: reference.id, label: labelToPlainText(reference.label) || reference.id };
  }

  const simpleId = raw.match(/^([A-Za-z_][A-Za-z0-9_-]*)$/);
  if (simpleId) return { id: simpleId[1], label: simpleId[1] };

  const normalizedTitle = labelToPlainText(unquote(raw)) || `Subgraph ${index}`;
  const generatedId = `subgraph-${index}-${normalizedTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}`;
  return { id: generatedId, label: normalizedTitle };
}

function addClass(classMap: Map<string, Set<string>>, id: string, className: string) {
  const classes = classMap.get(id) ?? new Set<string>();
  classes.add(className);
  classMap.set(id, classes);
}

function parseDirectiveTargets(rawTargets: string) {
  return rawTargets
    .split(/[\s,]+/)
    .map((target) => target.trim())
    .filter(Boolean);
}

export function parseFlowchart(source: string): FlowGraph {
  const nodesById = new Map<string, FlowNode>();
  const explicitLabels = new Map<string, string>();
  const nodeClasses = new Map<string, Set<string>>();
  const nodeStyles = new Map<string, FlowStyle>();
  const nodeLinks = new Map<string, string>();
  const nodeTooltips = new Map<string, string>();
  const classDefinitions = new Map<string, FlowStyle>();
  const edgeStyles = new Map<number, FlowStyle>();
  const edges: FlowEdge[] = [];
  const statements: Array<{ content: string; line: number }> = [];

  source.split(/\r?\n/).forEach((rawLine, index) => {
    splitStatements(stripMermaidComment(rawLine)).forEach((part) => {
      const content = part.trim();
      if (content) statements.push({ content, line: index + 1 });
    });
  });

  if (statements.length === 0) return { nodes: [], edges: [] };

  const header = statements.shift()!;
  const headerMatch = header.content.match(/^(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)$/i);
  if (!headerMatch) {
    throw new FlowParseError(
      header.line,
      'inicie com flowchart ou graph seguido de TB, TD, BT, LR ou RL.',
    );
  }

  let direction = headerMatch[1].toUpperCase() as FlowDirection;
  const subgraphs: Array<FlowSubgraph & { nodeSet: Set<string> }> = [];
  const subgraphsById = new Map<string, FlowSubgraph & { nodeSet: Set<string> }>();
  const subgraphStack: string[] = [];
  const subgraphNodeIds = new Map<string, Set<string>>();
  let subgraphIndex = 0;

  const addNode = (reference: NodeReference, line: number) => {
    const current = nodesById.get(reference.id);
    const label = reference.label ?? current?.data.label ?? reference.id;

    if (reference.label) {
      const explicitLabel = explicitLabels.get(reference.id);
      if (explicitLabel && explicitLabel !== reference.label) {
        throw new FlowParseError(
          line,
          `o nó ${reference.id} foi redefinido com outro rótulo.`,
        );
      }
      explicitLabels.set(reference.id, reference.label);
    }

    const nextNode = !current || reference.label || reference.shape
      ? createNode(reference.id, label, reference.shape ?? current?.data.shape)
      : current;
    nodesById.set(reference.id, nextNode);

    reference.classes.forEach((className) => addClass(nodeClasses, reference.id, className));
    const membership = subgraphNodeIds.get(reference.id) ?? new Set<string>();
    subgraphStack.forEach((subgraphId) => {
      membership.add(subgraphId);
      subgraphsById.get(subgraphId)?.nodeSet.add(reference.id);
    });
    subgraphNodeIds.set(reference.id, membership);
  };

  const addEdge = (source: NodeReference, target: NodeReference, arrow: ParsedArrow) => {
    const edgeIndex = edges.length;
    const edgeStyle = defaultEdgeStyle(arrow.lineStyle);
    const data: FlowEdgeData = {
      label: arrow.label,
      telemetry: arrow.telemetry,
      lineStyle: arrow.lineStyle,
      markerStart: arrow.markerStart,
      markerEnd: arrow.markerEnd,
      edgeId: arrow.edgeId,
    };
    edges.push({
      id: `e-${edgeIndex + 1}-${source.id}-${target.id}`,
      source: source.id,
      target: target.id,
      label: arrow.label,
      type: 'smoothstep',
      animated: false,
      data,
      style: edgeStyle,
      markerStart: arrow.markerStart === 'arrow' ? { type: MarkerType.Arrow } : undefined,
      markerEnd: arrow.markerEnd === 'arrow' ? { type: MarkerType.ArrowClosed } : undefined,
      labelStyle: { fontSize: 11, fontWeight: 700 },
      labelBgPadding: [7, 4],
      labelBgBorderRadius: 6,
    });
  };

  statements.forEach(({ content, line }) => {
    if (/^subgraph\b/i.test(content)) {
      const declaration = parseSubgraphDeclaration(content, line, ++subgraphIndex);
      let id = declaration.id;
      while (subgraphsById.has(id)) id = `${declaration.id}-${subgraphIndex}`;
      const subgraph = {
        id,
        label: declaration.label,
        parentId: subgraphStack.at(-1),
        nodeIds: [],
        classes: [],
        nodeSet: new Set<string>(),
      };
      subgraphs.push(subgraph);
      subgraphsById.set(id, subgraph);
      subgraphStack.push(id);
      return;
    }

    if (/^end$/i.test(content)) {
      subgraphStack.pop();
      return;
    }

    const directionMatch = content.match(/^direction\s+(TB|TD|BT|LR|RL)$/i);
    if (directionMatch) {
      const nextDirection = directionMatch[1].toUpperCase() as FlowDirection;
      if (subgraphStack.length > 0) {
        const subgraph = subgraphsById.get(subgraphStack.at(-1)!);
        if (subgraph) subgraph.direction = nextDirection;
      } else {
        direction = nextDirection;
      }
      return;
    }

    const classDefinitionMatch = content.match(/^classDef\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/i);
    if (classDefinitionMatch) {
      classDefinitions.set(classDefinitionMatch[1], parseStyleDeclarations(classDefinitionMatch[2]));
      return;
    }

    const classMatch = content.match(/^class\s+([^\s]+)\s+(.+)$/i);
    if (classMatch) {
      const targets = parseDirectiveTargets(classMatch[1]);
      const classes = parseDirectiveTargets(classMatch[2]);
      targets.forEach((target) => classes.forEach((className) => addClass(nodeClasses, target, className)));
      return;
    }

    const styleMatch = content.match(/^style\s+([^\s]+)\s+(.+)$/i);
    if (styleMatch) {
      const style = parseStyleDeclarations(styleMatch[2]);
      parseDirectiveTargets(styleMatch[1]).forEach((target) => {
        nodeStyles.set(target, mergeStyles(nodeStyles.get(target), style));
      });
      return;
    }

    const linkStyleMatch = content.match(/^linkStyle\s+([^\s]+)\s+(.+)$/i);
    if (linkStyleMatch) {
      const style = parseStyleDeclarations(linkStyleMatch[2]);
      parseDirectiveTargets(linkStyleMatch[1]).forEach((index) => {
        if (index.toLowerCase() === 'default') edgeStyles.set(-1, style);
        else if (/^\d+$/.test(index)) edgeStyles.set(Number(index), style);
      });
      return;
    }

    const clickMatch = content.match(/^(?:click|link)\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/i);
    if (clickMatch) {
      const target = clickMatch[1];
      const details = clickMatch[2];
      const urlMatch = details.match(/(?:href\s+)?["'](https?:\/\/[^"']+)["']/i);
      const tooltipMatch = details.match(/["']([^"']+)["']\s*$/);
      if (urlMatch) nodeLinks.set(target, urlMatch[1]);
      if (tooltipMatch) nodeTooltips.set(target, labelToPlainText(tooltipMatch[1]));
      return;
    }

    if (/^(?:title|accTitle|accDescr|%%\{|theme|config)\b/i.test(content)) return;

    let currentGroup = parseNodeGroup(content, line);
    currentGroup.references.forEach((reference) => addNode(reference, line));
    let remainder = currentGroup.rest.trim();

    while (remainder) {
      const arrow = parseArrow(remainder, line);
      const targetGroup = parseNodeGroup(arrow.rest, line);
      targetGroup.references.forEach((reference) => addNode(reference, line));
      currentGroup.references.forEach((source) => {
        targetGroup.references.forEach((target) => addEdge(source, target, arrow));
      });
      currentGroup = targetGroup;
      remainder = currentGroup.rest.trim();
    }
  });

  const defaultClassStyle = classDefinitions.get('default');
  nodesById.forEach((node, id) => {
    const classes = [...(nodeClasses.get(id) ?? [])];
    const classStyle = classes.reduce<FlowStyle | undefined>(
      (current, className) => mergeStyles(current, classDefinitions.get(className)),
      defaultClassStyle,
    );
    const subgraphIds = [...(subgraphNodeIds.get(id) ?? [])];
    const subgraphLabels = subgraphIds.map((subgraphId) => subgraphsById.get(subgraphId)?.label ?? subgraphId);
    const style = mergeStyles(classStyle, nodeStyles.get(id));
    nodesById.set(id, {
      ...node,
      data: {
        ...node.data,
        classes,
        subgraphIds,
        subgraphLabels,
        ...(Object.keys(style).length > 0 ? { style } : {}),
        ...(nodeLinks.has(id) ? { link: nodeLinks.get(id) } : {}),
        ...(nodeTooltips.has(id) ? { tooltip: nodeTooltips.get(id) } : {}),
      },
    });
  });

  const defaultLinkStyle = edgeStyles.get(-1);
  edges.forEach((edge, index) => {
    const linkStyle = mergeStyles(defaultLinkStyle, edgeStyles.get(index));
    if (Object.keys(linkStyle).length === 0) return;
    edge.style = { ...edge.style, ...edgeCssStyle(linkStyle) };
  });

  if (nodesById.size === 0 && edges.length === 0 && subgraphs.length === 0) {
    return { nodes: [], edges: [] };
  }

  return {
    nodes: [...nodesById.values()],
    edges,
    direction,
    subgraphs: subgraphs.map(({ nodeSet, ...subgraph }) => ({
      ...subgraph,
      nodeIds: [...nodeSet],
    })),
  };
}

export const flowRoutes: Record<
  FlowRouteId,
  { label: string; requiresTelemetry?: boolean }
> = {
  all: { label: 'Todos os fluxos' },
  happy: { label: 'Caminho feliz' },
  error: { label: 'Erro' },
  alternative: { label: 'Alternativo / Exceção' },
  async: { label: 'Assíncrono / Telemetria', requiresTelemetry: true },
};

export const flowRouteOptions = [
  'all',
  'happy',
  'error',
  'alternative',
  'async',
] as const satisfies readonly FlowRouteId[];
