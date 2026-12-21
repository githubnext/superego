import { expect, it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { matchFolders, matchNames, pathQuery, recentFolders } from '../src/renderer/folder-field.tsx'

const thread = (root: string, activeAt: number) => ({ project: { root }, activeAt, createdAt: 0 }) as unknown as ThreadInfo

it("lists each project once, by its threads' latest activity", () => {
  expect(recentFolders([thread('/a', 1), thread('/b', 5), thread('/a', 9), thread('/c', 3)])).toEqual(['/a', '/b', '/c'])
})

it('matches by the folder’s name first, then its path, the most recent first among equals', () => {
  const folders = ['/Users/me/dev/superego', '/Users/me/dev/ledger', '/Users/me/notes/dev-log', '/srv/super']
  expect(matchFolders(folders, '')).toEqual(folders)
  expect(matchFolders(folders, 'sup')).toEqual(['/Users/me/dev/superego', '/srv/super'])
  expect(matchFolders(folders, 'dev')).toEqual(['/Users/me/notes/dev-log', '/Users/me/dev/superego', '/Users/me/dev/ledger'])
  expect(matchFolders(folders, '~/dev/l')).toEqual(['/Users/me/dev/ledger'])
  expect(matchFolders(folders, 'nothing')).toEqual([])
})

it('reads what’s typed as a path when it starts with / or ~, or has a / in it: the folder to list, and the name being typed', () => {
  expect(pathQuery('/')).toEqual({ dir: '/', name: '' })
  expect(pathQuery('~')).toEqual({ dir: '~/', name: '' })
  expect(pathQuery('~/dev/sup')).toEqual({ dir: '~/dev/', name: 'sup' })
  expect(pathQuery('dev/')).toEqual({ dir: 'dev/', name: '' })
  expect(pathQuery('/Users/me/.co')).toEqual({ dir: '/Users/me/', name: '.co' })
  expect(pathQuery('superego')).toBeUndefined()
  expect(pathQuery('')).toBeUndefined()
})

it('matches the folders in a folder by the name being typed: those it starts first, then fuzzily, by name among equals', () => {
  const names = ['superego', 'Super Duper', 'pi-super', 'sandbox', 'ledger']
  expect(matchNames(names, '')).toEqual(['ledger', 'pi-super', 'sandbox', 'Super Duper', 'superego'])
  expect(matchNames(names, 'sup')).toEqual(['Super Duper', 'superego', 'pi-super'])
  expect(matchNames(names, 'sd')).toEqual(['Super Duper'])
  expect(matchNames(names, 'zzz')).toEqual([])
})
