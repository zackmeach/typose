import { Icon, type IconName } from './icons'

/** A file's mark by its extension; `markdown` says a file is Markdown whatever it is called. */
export function FileIcon({ path, markdown = false }: { path: string; markdown?: boolean }) {
  const name: IconName = markdown || /\.(md|markdown)$/i.test(path) ? 'markdown'
    : /\.(csv|tsv)$/i.test(path) ? 'table'
    : /\.(jsonl|ndjson)$/i.test(path) ? 'json-lines'
    : /\.jsonc?$/i.test(path) ? 'json'
    : /\.ya?ml$/i.test(path) ? 'list-tree'
    : /\.log$/i.test(path) ? 'output'
    : 'file-text'
  return <Icon name={name} className="file-icon" />
}

export function AppIcon({ className = 'glyph' }: { className?: string }) {
  return <svg className={className} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.3" strokeLinecap="round" aria-hidden="true" focusable="false">
    <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" /><path d="M5 5h6M8 5v6" />
  </svg>
}
