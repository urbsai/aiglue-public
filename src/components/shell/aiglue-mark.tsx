/**
 * The aiglue mark: a drop of glue (superglue's family) holding two joined nodes, a question and its answer,
 * so it reads as both glue and orchestration. Drawn on lucide's 24px grid with the same stroke style, so it
 * sits alongside the other icons. The favicon in src/app/icon.svg uses the same paths.
 */
export function AiglueMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z" />
      <path d="M9.5 17.5 14.5 13" strokeWidth={1.6} />
      <circle cx="9.5" cy="17.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="13" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}
