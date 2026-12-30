export const STRUKT_FORMAT_VERSION = 1;

export * from './model';
export * from './components';
export * from './shapes';
export * from './ids';
export * from './suggest';
export * from './connector';
export * from './tree';
export * from './applyOps';
export * from './share';
export * from './geometry';
export * from './syncLayout';
export * from './placement';
export * from './snap';
export * from './clipboard';
export * from './diff';
export * from './compare';
export type { ChatTarget, ChatEdit, SketchShape, ChatSearchActivity, ChatWorkspaceItem } from './chatEdit';
export { readChatEdit, sketchEditError } from './chatEdit';
export type { RichBlock, RichDoc, RichTone } from './richDoc';
export { RICH_DOC_SCHEMA, RICH_LIMITS, readRichDoc } from './richDoc';
export type { A2uiRead, ChatSegment } from './a2ui';
export { A2UI_CATALOG_ID, A2UI_COMPONENTS, A2UI_FENCE, A2UI_FUNCTIONS, A2UI_LIMITS, A2UI_VERSION, readA2uiMessages, splitA2ui, stripA2ui } from './a2ui';
export { splitDiagram } from './splitDiagram';
export type { DiagramPart } from './chatEdit';
export { readChatModel } from './chatModel';
export type { ChatModelChoice } from './chatModel';
export { addCanvasDiagram, canvasFrameOf, canvasFrames, canvasFrameModel, splitCanvasDiagram } from './canvasDiagrams';
export { readWorkspaceOps } from './workspaceEdit';
export type { WorkspaceOp } from './workspaceEdit';

export * from './aiProviders';

export { catalogMatches } from './catalogSearch';
export * from './textMerge';
export * from './lines';
