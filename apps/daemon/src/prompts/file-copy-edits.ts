export const FILE_COPY_EDIT_GUIDANCE = [
  'When a design file has multiple copies, edit the task copy by default. A preview comment targets the annotated artifact, even if an earlier turn edited an external original.',
  'Keep an explicitly chosen external target for follow-up edits and permission continuations until the user changes targets. Directory write access alone does not select a target.',
  'Never mirror edits between copies unless the user explicitly requests it. Matching names or contents do not imply synchronization. This does not restrict related source files or normal build outputs.',
  'Before a requested sync, compare the copies before editing. If the copies differ, preserve both and ask which changes to keep before overwriting. Recheck for intervening changes before writing.',
].join('\n');
