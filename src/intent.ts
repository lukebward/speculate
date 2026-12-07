/**
 * Prompt intent (DESIGN.md §13): the person's own words name the first read.
 *
 * `prompt.submit` fires before the model has read the prompt, which is the
 * earliest moment any signal exists. Unambiguous references map to one
 * concrete read: a single GitHub pull request or issue URL in a short prompt,
 * or an explicit directory listing. Anything ambiguous (multiple URLs,
 * sub-resource paths like `/commits`, pasted code blocks, or long dumps) maps
 * to nothing. A wrong guess costs one wasted read; a vague one would cost one
 * on most prompts.
 *
 * Each mapping names a tool and exact arguments. The speculator then admits
 * it only for a tool that already ran read-only through the host with exactly
 * those argument keys, so a mapping never invents an argument shape.
 */

export interface IntentMapping {
  tool: string;
  args: Record<string, unknown>;
  /** Stable identity for feedback; never contains argument values. */
  ruleId: string;
}

const MAX_URL_PROMPT_CHARS = 2_000;

/**
 * Any GitHub PR or issue URL in a prompt. Trailing path segments (such as
 * `/files` or `/commits`) are captured so sub-resource links can be declined
 * rather than mis-mapped to the top-level PR or issue read.
 */
const GITHUB_ITEM_URL =
  /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|issues)\/([1-9]\d*)(\/[A-Za-z0-9_./-]*)?(?:[?#][^\s"'`<>)\]]*)?/gi;

const WORKSPACE_LISTING =
  /^(?:please\s+)?(?:list|show)(?:\s+me)?\s+(?:(?:the\s+)?(?:contents|files|entries)\s+(?:in|of)\s+)?(?:the\s+)?(?:workspace|current|working)(?:\s+directory)?\.?$/i;
const ABSOLUTE_LISTING =
  /^(?:please\s+)?(?:list|show)(?:\s+me)?\s+(?:(?:the\s+)?(?:contents|files|entries)\s+(?:in|of)\s+)?(\/[^\s"'`]+?)\.?$/i;

/** Candidate reads for one prompt, most specific first; [] when none apply. */
export function intentMappings(text: string, cwd: string): IntentMapping[] {
  const input = text.trim();

  if (input.length <= MAX_URL_PROMPT_CHARS && !input.includes('```')) {
    const urls = [...input.matchAll(GITHUB_ITEM_URL)];
    if (urls.length === 1) {
      const match = urls[0]!;
      const subpath = match[5];
      if (!subpath || subpath === '/') {
        const owner = match[1]!;
        const repo = match[2]!;
        const kind = match[3]!.toLowerCase();
        const itemNumber = Number(match[4]);
        if (Number.isSafeInteger(itemNumber)) {
          if (kind === 'pull') {
            return [
              { tool: 'get_pull_request', args: { owner, repo, pull_number: itemNumber }, ruleId: 'intent:pull-request' },
              { tool: 'pull_request_read', args: { owner, repo, pullNumber: itemNumber, method: 'get' }, ruleId: 'intent:pull-request' },
            ];
          }
          return [
            { tool: 'get_issue', args: { owner, repo, issue_number: itemNumber }, ruleId: 'intent:issue' },
            { tool: 'issue_read', args: { owner, repo, issue_number: itemNumber, method: 'get' }, ruleId: 'intent:issue' },
          ];
        }
      }
    }
  }

  if (WORKSPACE_LISTING.test(input)) {
    return [{ tool: 'list_directory', args: { path: cwd }, ruleId: 'intent:list-directory' }];
  }

  const absolute = ABSOLUTE_LISTING.exec(input);
  if (absolute) {
    return [{ tool: 'list_directory', args: { path: absolute[1]! }, ruleId: 'intent:list-directory' }];
  }
  return [];
}
