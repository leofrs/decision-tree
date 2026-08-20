import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { FlowNode } from '../data/flow';
import { RichLabel } from './RichLabel';

const categoryLabel = {
  startEnd: 'INÍCIO / FIM',
  primary: 'FLUXO PRINCIPAL',
  decision: 'DECISÃO',
  alternative: 'ALTERNATIVO / EXCEÇÃO',
  async: 'ASSÍNCRONO / TELEMETRIA',
  error: 'ERRO',
  generic: 'NÓ MERMAID',
};

export function FlowNodeCard({
  data,
  selected,
  sourcePosition = Position.Bottom,
  targetPosition = Position.Top,
}: NodeProps<FlowNode>) {
  const isDecision = data.shape === 'diamond';
  const isStartEnd = data.category === 'startEnd';
  const customStyle = data.style ?? {};

  return (
    <div
      className={[
        'flow-node',
        `flow-node--${data.category}`,
        `flow-node--shape-${data.shape}`,
        isDecision ? 'flow-node--diamond' : '',
        isStartEnd || data.shape === 'stadium' ? 'flow-node--pill' : '',
        selected ? 'is-selected' : '',
      ].join(' ')}
      title={data.tooltip ?? data.title}
      style={{
        background: typeof customStyle.fill === 'string' ? customStyle.fill : undefined,
        borderColor: typeof customStyle.stroke === 'string' ? customStyle.stroke : undefined,
        borderWidth: typeof customStyle.strokeWidth === 'number' ? customStyle.strokeWidth : undefined,
        color: typeof customStyle.color === 'string' ? customStyle.color : undefined,
        opacity: typeof customStyle.opacity === 'number' ? customStyle.opacity : undefined,
        fontSize: typeof customStyle.fontSize === 'number' ? customStyle.fontSize : undefined,
        fontWeight: typeof customStyle.fontWeight === 'number' ? customStyle.fontWeight : undefined,
      }}
    >
      <Handle type="target" position={targetPosition} className="flow-handle" />

      {isDecision ? (
        <div className="flow-node__diamond-content">
          <span className="flow-node__code">{data.code}</span>
          <RichLabel value={data.richTitle} className="flow-node__title" />
        </div>
      ) : (
        <div className="flow-node__content">
          {!isStartEnd && <span className="flow-node__eyebrow">{categoryLabel[data.category]}</span>}
          {data.subgraphLabels.length > 0 && (
            <span className="flow-node__subgraph">{data.subgraphLabels.join(' / ')}</span>
          )}
          {isStartEnd ? (
            <RichLabel value={data.richTitle} className="flow-node__code" />
          ) : (
            <span className="flow-node__code">{data.code}</span>
          )}
          {!isStartEnd && <RichLabel value={data.richTitle} className="flow-node__title" />}
        </div>
      )}

      <Handle type="source" position={sourcePosition} className="flow-handle" />
    </div>
  );
}
