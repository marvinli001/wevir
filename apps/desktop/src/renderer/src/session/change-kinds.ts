export type ChangeKind = 'code' | 'tests' | 'mock' | 'generated' | 'docs';

export function changeKind(path: string): ChangeKind {
  const name = path.replaceAll('\\', '/').toLowerCase();
  if (
    /(^|\/)(__mocks__|__snapshots__|mocks?|fixtures?|snapshots?)(\/|$)|[._-](mock|snap|snapshot)(\.|$)/.test(
      name,
    )
  )
    return 'mock';
  if (
    /(^|\/)(generated|__generated__|dist|build)\/|\.(gen|generated|pb|min)\.|\.lockb?$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json|go\.sum)$/.test(
      name,
    )
  )
    return 'generated';
  if (
    /(^|\/)(__tests__|tests?|specs?|e2e)\/|(^|[/._-])(test|spec|e2e)[._-]|test\.(java|kt)$/.test(
      name,
    )
  )
    return 'tests';
  if (
    /(^|\/)(docs?|documentation)\/|\.(mdx?|rst|adoc|txt)$|(^|\/)(readme|license|changelog)$/.test(
      name,
    )
  )
    return 'docs';
  return 'code';
}
