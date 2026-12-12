// Antigravity Agent, UI half: what a thread's Antigravity waits on the user for, as the thread's cards (approval.tsx);
// above the composer, Antigravity not signed in (notes.tsx); on first-run setup, Antigravity when it's there
// (setup.tsx); Settings → Agents & Profiles → Antigravity, agy on each machine (settings.tsx).
import { defineUiExtension } from '@superegotools/app/ui'
import { useApprovals } from './approval.tsx'
import { SignInNotice } from './notes.tsx'
import { AntigravitySection } from './settings.tsx'
import { AntigravityFound } from './setup.tsx'
import { about, SECTION } from './shared.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.cards(useApprovals)
    superego.slot('composer.above', SignInNotice, { order: 30 })
    superego.slot('onboarding', AntigravityFound)
    superego.settings(SECTION, AntigravitySection)
  },
})
