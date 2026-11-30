// The channel a pane's page asks its dialogs on (preload/page.ts → main/web-views.ts): apart from the window's bridge,
// as the page's preload is built on its own and may take nothing of the window's preload with it.
export const PAGE_DIALOG = 'superego:page-dialog'
