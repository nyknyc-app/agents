// The agent docs (docs/agents/) before and after the kits are on npm and PyPI (AG10c). A sentence that is true only
// before the first publish sits between `<!--until-published-->` and `<!--/until-published-->`; its replacement
// between `<!--once-published-->` and `<!--/once-published-->`. Both may sit inside a paragraph.
//
// - The packages' READMEs (scripts/sdk-pack.ts) always take the published text: they are read on npm and PyPI, so
//   only after publishing.
// - nyknyc.app's docs (apps/home src/agent-docs.ts `AGENT_KITS_PUBLISHED`) take the published text only once the
//   packages are live: until then `npm install @nyknyc/agent` would fail for whoever reads them.
// Pure, no I/O. Exported to github.com/nyknyc-app/agents with the pack scripts.

const BLOCK = /<!--(until|once)-published-->(.*?)<!--\/\1-published-->/gsu;

/** `text` as it reads before (`published` false) or after the first publish. Throws on a marker left unpaired. */
export function agentDocsAt(text: string, published: boolean): string {
  const kept = text.replace(BLOCK, (_block, when: string, inner: string) =>
    (when === 'once') === published ? inner : '',
  );
  const left = /<!--\/?(until|once)-published-->/u.exec(kept);
  if (left !== null) throw new Error(`a marker without its pair: ${left[0]}`);
  return kept;
}
