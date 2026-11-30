import { expect, it } from 'vitest'
import { answerOf, partsOf } from '../src/question.ts'

it('takes the last paragraph as the question, the rest as context', () => {
  expect(partsOf('Which colour?')).toEqual({ context: '', ask: 'Which colour?' })
  expect(partsOf('I looked.\n\nTwo ways:\nfast, or slow.\n\n  Which should I do?  ')).toEqual({ context: 'I looked.\n\nTwo ways:\nfast, or slow.', ask: 'Which should I do?' })
})

it('leaves it all as context when it ends on a list or code', () => {
  expect(partsOf('Pick one:\n\n- red\n- blue')).toEqual({ context: 'Pick one:\n\n- red\n- blue', ask: '' })
  expect(partsOf('Run this?\n\n```sh\nrm -rf x\n```')).toEqual({ context: 'Run this?\n\n```sh\nrm -rf x\n```', ask: '' })
})

it('picks an option by its number', () => {
  const options = [{ label: 'red' }, { label: 'blue' }]
  expect(answerOf('2', options)).toBe('blue')
  expect(answerOf(' 1 ', options)).toBe('red')
  expect(answerOf('3', options)).toBe('3')
  expect(answerOf('2 please', options)).toBe('2 please')
})
