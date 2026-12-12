// Project pages, UI half: a page for each project (page.tsx), which its row in the sidebar opens while this is on (the
// core's `superego.projectPage`; off, a row opens the project's conversation, as before). On the page, its On deck
// (on-deck.tsx, the project's cards) and Threads, among the sections extensions draw there (`project.section`); in the
// sidebar, On deck (sidebar.tsx, `sidebar.section`): the projects with cards waiting on you. With it on, a pane's ···
// pins it to its project (the core's, as it offers that while a project's page is claimed), and Home's Needs you lists
// the cards waiting on you (unread's, which asks whether this is on). Experimental, off until turned on.
import { defineUiExtension } from '@superegotools/app/ui'
import { OnDeck, ON_DECK_ORDER } from './on-deck.tsx'
import { ProjectPage, ProjectThreads, THREADS_ORDER } from './page.tsx'
import { about } from './shared.ts'
import { OnDeckGroup } from './sidebar.tsx'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.projectPage(ProjectPage)
    superego.slot('project.section', OnDeck, { order: ON_DECK_ORDER })
    superego.slot('project.section', ProjectThreads, { order: THREADS_ORDER })
    superego.slot('sidebar.section', OnDeckGroup)
  },
})
