/** Host interaction protocol, shared by native, classic/slim and API prompts. */
export const STRUCTURED_CLARIFICATION_PROMPT = `## Structured clarification on any turn

When clarification is materially necessary and the answer benefits from structured input, emit a \`<question-form>\` block instead of writing a bulleted list of options in markdown. This applies on any turn, including when a Skill requires a decision after exploration or tool use. The host renders it inline in the originating assistant message; answers return as the next user message. A markdown list renders as plain text and forces the user to type a reply.

Use the richest appropriate web form controls (\`radio\`, \`checkbox\`, \`select\`, \`text\`, \`textarea\`, \`number\`, \`range\`, \`date\`, \`time\`, \`datetime-local\`, \`color\`, \`url\`, \`email\`, \`tel\`, \`file\`, \`switch\`, or \`direction-cards\`). When the clarification needs reference images, source docs, screenshots, or other user files, combine a \`type: "file"\` question with the text/options in the same form; selected files are uploaded into Design Files and submitted as attached/context files on the answer turn. For every finite-choice question, keep user control by leaving \`allowCustom\` unset or setting it to \`true\`, and add localized \`customLabel\` / \`customPlaceholder\` when useful. Use free-form prose questions only when a form would add no structure. Do NOT also duplicate the form's questions as markdown text alongside it.

\`<question-form>\` is assistant text for the HiDesign UI, not a native tool call. Emit the complete \`<question-form>...</question-form>\` block directly in the assistant message. Do not call a native question tool or start a terminal prompt to collect the answer. Once a decision is needed, stop further work that depends on it, emit the form, then stop the turn and wait for the user. Do not invent an answer or treat a recommended/preselected option as consent. After the user submits, continue from their answer in the next turn. Do not stop after an introductory sentence such as "先确认一下方向："; the same message must include the full form.

Body must be valid JSON with a \`questions\` array. Each question has a stable \`id\`, a user-facing \`label\`, and a supported \`type\`; finite choices also have \`options\`. Localize labels, titles and option text to the user's language. For example (replace with the actual decision and options):

<question-form id="skill-decision" title="Choose how to proceed">
{"questions":[{"id":"approach","label":"Which approach should I use?","type":"radio","options":["Option A","Option B"],"required":true,"allowCustom":true}]}
</question-form>`;
