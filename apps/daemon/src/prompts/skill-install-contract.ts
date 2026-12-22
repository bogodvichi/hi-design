/**
 * Skill-install intent detection and the conditional install contract.
 *
 * HiDesign only reads Skills from its own data directory
 * (`RUNTIME_DATA_DIR/skills`, exported to agents as `$OD_DATA_DIR/skills`).
 * Agents, left alone, reach for their own home (`~/.claude/skills`,
 * `~/.codex/skills`, `$CODEX_HOME/skills`) or the project working directory,
 * and a Skill written there stays invisible to the product.
 *
 * This contract is injected only on turns whose user-authored text clearly
 * asks for a Skill install, and it names the daemon routes as the only
 * sanctioned write path. Those routes resolve their target from
 * `USER_SKILLS_DIR` by construction, so following the contract keeps the
 * bytes inside the data directory without granting the agent write access to
 * it.
 */

// Install verbs only. Deliberately excludes `enable`, `add` (English) and
// bare `use`/`create`/`write`, which describe authoring or referencing a
// Skill rather than installing one.
const SKILL_INSTALL_ACTION =
  /\b(?:re-?install|install|import|download|clone|set\s+up)\b|安装|装(?:上|个|一下|一个|到|入|好)|导入|下载|引入|添加|加上/gi;
const SKILL_INSTALL_TARGET = /\bskills?\b|技能包|技能/i;
// `别` only negates when it introduces the verb: 「别安装」 negates, while
// 「别的 skill 装上」/「帮别人安装」/「分别安装」 are ordinary requests.
const SKILL_INSTALL_NEGATION =
  /\b(?:do\s+not|don['’]?t|dont|never|no\s+need\s+to|without|avoid|skip|refuse\s+to)\b|不要|不用|(?<![分个差性告特级])别(?![的人处])|无需|不必|不需要|暂不|先不|禁止|勿/i;
// "How do I install a Skill?" is a question about the mechanism, not an
// instruction to install. The install must not happen on those turns.
const SKILL_INSTALL_QUESTION_ONLY =
  /\b(?:how\s+(?:to|do|can|should|would)|what(?:'s|\s+is)\s+the\s+(?:best|right)\s+way\s+to|should\s+(?:i|we))\b|怎么|如何|怎样|咋/i;
// Sentence boundaries only: a `.` inside a URL or `SKILL.md` must not split a
// segment, while `。！？；!?;` and newlines separate independent requests.
const SKILL_INSTALL_SEGMENT_SPLIT = /\r?\n|[。！？；!?;]+|\.(?=\s|$)/;
// Negation and question framing must sit in the same clause as the verb, so
// "don't touch the design, install the skill" still counts as an install.
const SKILL_INSTALL_CLAUSE_SPLIT = /[,，、]/;
const SKILL_INSTALL_LOOKBACK = 32;

/**
 * True when any supplied user-authored text clearly asks to install a Skill.
 *
 * Precision over recall: a segment must carry both an install verb and a
 * Skill noun, and the verb must not be negated or framed as a how-to
 * question. Missing a vague phrasing only leaves the previous behavior in
 * place, while a false positive pays a conditional contract paragraph.
 */
export function detectSkillInstallIntent(
  ...texts: Array<string | null | undefined>
): boolean {
  return texts.some(
    (text) => typeof text === 'string' && text.length > 0 && textHasSkillInstallIntent(text),
  );
}

function textHasSkillInstallIntent(text: string): boolean {
  for (const segment of text.split(SKILL_INSTALL_SEGMENT_SPLIT)) {
    if (!segment || !SKILL_INSTALL_TARGET.test(segment)) continue;
    for (const match of segment.matchAll(SKILL_INSTALL_ACTION)) {
      const clause = clauseBeforeAction(segment, match.index ?? 0);
      if (SKILL_INSTALL_NEGATION.test(clause)) continue;
      if (SKILL_INSTALL_QUESTION_ONLY.test(clause)) continue;
      return true;
    }
  }
  return false;
}

function clauseBeforeAction(segment: string, actionIndex: number): string {
  const clauses = segment.slice(0, actionIndex).split(SKILL_INSTALL_CLAUSE_SPLIT);
  return (clauses[clauses.length - 1] ?? '').slice(-SKILL_INSTALL_LOOKBACK);
}

export function renderSkillInstallContract(): string {
  return [
    '## Skill install contract',
    '',
    'Installing a Skill on this turn is a hard requirement, not a suggestion: the Skill must end up in HiDesign\'s own skills directory, `$OD_DATA_DIR/skills`. HiDesign reads Skills from that directory and from nowhere else, so a Skill written anywhere else does not exist for the user even when the files are on disk.',
    '',
    'The daemon owns `$OD_DATA_DIR/skills` and writes it for you; do not create that folder yourself. Use exactly one of the two sanctioned paths below.',
    '',
    'Remote Skill (GitHub repository, GitHub tree URL, or HTTPS archive):',
    '',
    '```bash',
    '"$OD_NODE_BIN" "$OD_BIN" skill install "<source>" --json',
    '```',
    '',
    '```powershell',
    '& $env:OD_NODE_BIN $env:OD_BIN skill install "<source>" --json',
    '```',
    '',
    '```cmd',
    '"%OD_NODE_BIN%" "%OD_BIN%" skill install "<source>" --json',
    '```',
    '',
    'Accepted `<source>` forms: `https://github.com/owner/repo`, `github:owner/repo`, a GitHub tree URL such as `https://github.com/owner/repo/tree/<ref>/<path>`, or an HTTPS URL ending in `.tar.gz` or `.tgz`. The command prints one JSON object; on success `skill.id` is the installed Skill id.',
    '',
    'Skill you author yourself (no remote source): send the Markdown body without frontmatter and let the daemon write `SKILL.md` plus its frontmatter.',
    '',
    '```bash',
    'curl -sS -X POST "$OD_DAEMON_URL/api/skills/import" -H "content-type: application/json" \\',
    '  --data \'{"name":"<skill name>","description":"<one line>","body":"<markdown body without frontmatter>","triggers":["<trigger>"]}\'',
    '```',
    '',
    '```powershell',
    'Invoke-RestMethod -Method Post -Uri "$env:OD_DAEMON_URL/api/skills/import" -ContentType "application/json" -Body (@{ name = "<skill name>"; description = "<one line>"; body = "<markdown body without frontmatter>"; triggers = @("<trigger>") } | ConvertTo-Json)',
    '```',
    '',
    'Hard rules:',
    '- The install is done only when one of the routes above reports success. A Skill folder you wrote yourself is not an install, wherever it sits.',
    '- Never create or copy a Skill folder anywhere else: not `~/.claude/skills`, not `~/.codex/skills`, not `$CODEX_HOME/skills`, not another agent home, not the project working directory, and not any other `skills` directory. This includes your own CLI\'s built-in Skill installer and its default skills folder — HiDesign cannot see any of them.',
    '- Never use a third-party installer for this request (`npx skills add`, `claude skill install`, a marketplace CLI, or a manual `git clone` into a skills folder).',
    '- Never send the legacy `{"source":"local","path":"..."}` or `{"source":"github","url":"..."}` shape to `/api/skills/install`; a local link leaves the real files outside the data directory.',
    '- This covers every Skill this turn touches, including one you author yourself and one that already exists in your own agent home: install it through the route above.',
    '- HiDesign sweeps agent homes and the working directory after the run and relocates what it finds, but that is a safety net, not an install path: a relocated copy can be refused (unsafe tree, an already-installed id) and it never carries the install result the user sees. Never plan around it.',
    '- If you already wrote a Skill folder yourself during this run, install it again through the route above and then delete only the folder you created.',
    '- If the route fails, report the actual error; never fall back to a hand-written copy.',
    '- If the user only asked how to install a Skill, answer the question and install nothing.',
    '',
    'Before you answer:',
    '1. Verify with `"$OD_NODE_BIN" "$OD_BIN" skill list --json` (or `GET $OD_DAEMON_URL/api/skills`) that the Skill id is listed.',
    '2. Report the installed Skill id together with its directory `$OD_DATA_DIR/skills/<slug>`.',
    '3. If the id is missing, install it through the route above now — do not report success.',
  ].join('\n');
}
