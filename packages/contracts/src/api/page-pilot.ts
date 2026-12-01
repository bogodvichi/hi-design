export type PagePilotRange = { startOffset: number; endOffset: number };

export type PagePilotVueNode = {
  id: string;
  tag: string;
  parentId: string | null;
  range: PagePilotRange;
  startTag: PagePilotRange;
  endTag?: PagePilotRange;
  attrs: { name: string; value: string; range: PagePilotRange }[];
  texts: { key: number; value: string; range: PagePilotRange }[];
  conditional: boolean;
  repeated?: boolean;
  boundStyle: boolean;
};

export type PagePilotVuePreview = {
  html: string;
  entrySource: string;
  /** A registered compiled artifact can open its original HTML entry. */
  entryFile?: string;
  /** The build has already put the selection markers into the loaded document. */
  instrumentedHtml?: boolean;
  components: { filePath: string; source: string; nodes: PagePilotVueNode[]; globalStyles: { sheet: string; range: PagePilotRange }[] }[];
  stylesheets: { filePath: string; text: string }[];
};

export type PagePilotVueBuildRequest = { file: string };

export type PagePilotPreparationRequest =
  | { kind: 'file'; file: string }
  | { kind: 'preview'; conversationId: string; url: string; entryFile?: string };

export type PagePilotDocument = {
  fileName: string;
  assetFile: string;
  source: string;
  writableFiles: string[];
  requiresBuild: boolean;
  initialHash?: string;
  vue?: PagePilotVuePreview;
  embeddedHtml?: string;
};

export type PagePilotPreparationResponse =
  | { kind: 'ready'; document: PagePilotDocument }
  | { kind: 'choose-entry'; entries: string[] }
  | { kind: 'unmapped' };
