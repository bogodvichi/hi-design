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
  components: { filePath: string; source: string; nodes: PagePilotVueNode[]; globalStyles: { sheet: string; range: PagePilotRange }[] }[];
  stylesheets: { filePath: string; text: string }[];
};
