/** Z79's name for revealing a file on this platform. */
export const SHOW = process.platform === 'darwin' ? 'Show in Finder' : process.platform === 'linux' ? 'Show in folder' : 'Show in Explorer'
/** Z79's name for opening a file in another app: the system's own Open-with flow on Windows and macOS. */
export const OPEN_WITH = process.platform === 'linux' ? 'Open with default app' : 'Open with…'

/** Independent acceptance lists from brief §§3.2, 4.3 and 7.2: each menu's rows in order, '|' for a separator. */
export const MENU_ROWS = (exit: string): Record<'File' | 'Edit' | 'View' | 'Help', string[]> => ({
  File: ['Open file…', 'Open folder…', 'Reload', 'Print…', '|', 'Copy path', SHOW, OPEN_WITH, '|', 'Close tab', 'Reopen closed tab', 'Clear recently closed tabs', '|', 'Settings', exit],
  Edit: ['Copy selection', '|', 'Find in file…', 'Next match', 'Previous match', 'Go to line / row…'],
  View: ['Command palette', 'Start page', '|', 'Toggle sidebar', 'Refresh folders', '|', 'Switch lens', 'Wrap lines', '|', 'Split right', 'Move tab right', 'Close card', '|',
    'Zoom in', 'Zoom out', 'Reset zoom', 'Full screen', '|', 'Theme: light', 'Theme: dark', 'Theme: system'],
  Help: ['Keyboard shortcuts']
})
