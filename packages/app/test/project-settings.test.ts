// A project's settings form (project-settings.tsx): the control each declared setting's schema gets.
import { expect, it } from 'vitest'
import { controlOf } from '../src/renderer/project-settings.tsx'

it('gives each schema a control: a switch, a list, a field, else its JSON', () => {
  expect(controlOf({ type: 'boolean' })).toEqual({ kind: 'boolean' })
  expect(controlOf({ type: 'string' })).toEqual({ kind: 'string' })
  expect(controlOf({ type: 'integer' })).toEqual({ kind: 'number', integer: true })
  expect(controlOf({ type: 'number' })).toEqual({ kind: 'number', integer: false })
  expect(controlOf({ type: 'string', enum: ['a', 'b'] })).toEqual({ kind: 'choice', options: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] })
  expect(controlOf({ anyOf: [{ const: 'lead' }, { const: 'solo' }] })).toEqual({ kind: 'choice', options: [{ value: 'lead', label: 'lead' }, { value: 'solo', label: 'solo' }] })
  // A constant with a title is shown by it: a machine by its name, kept by its id.
  expect(controlOf({ anyOf: [{ const: 'd1', title: 'workbox' }] })).toEqual({ kind: 'choice', options: [{ value: 'd1', label: 'workbox' }] })
  expect(controlOf({ type: 'object', properties: { profile: { type: 'string' } } })).toEqual({ kind: 'json' })
  expect(controlOf(undefined)).toEqual({ kind: 'json' })
})
