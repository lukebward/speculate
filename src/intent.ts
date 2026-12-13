/**
 * Prompt intent (DESIGN.md §13): the person's own words name the first read.
 *
 * `prompt.submit` fires before the model has read the prompt, which is the
 * earliest moment any signal exists. An explicit directory listing maps to
 * one concrete read; anything else maps to nothing. Links in a prompt are
 * handled by promptUrls.ts, which learns the mapping per server instead of
 * naming one here.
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

const WORKSPACE_LISTING =
  /^(?:please\s+)?(?:list|show)(?:\s+me)?\s+(?:(?:the\s+)?(?:contents|files|entries)\s+(?:in|of)\s+)?(?:the\s+)?(?:workspace|current|working)(?:\s+directory)?\.?$/i;
const ABSOLUTE_LISTING =
  /^(?:please\s+)?(?:list|show)(?:\s+me)?\s+(?:(?:the\s+)?(?:contents|files|entries)\s+(?:in|of)\s+)?(\/[^\s"'`]+?)\.?$/i;

/** Candidate reads for one prompt, most specific first; [] when none apply. */
export function intentMappings(text: string, cwd: string): IntentMapping[] {
  const input = text.trim();

  if (WORKSPACE_LISTING.test(input)) {
    return [{ tool: 'list_directory', args: { path: cwd }, ruleId: 'intent:list-directory' }];
  }

  const absolute = ABSOLUTE_LISTING.exec(input);
  if (absolute) {
    return [{ tool: 'list_directory', args: { path: absolute[1]! }, ruleId: 'intent:list-directory' }];
  }
  return [];
}
