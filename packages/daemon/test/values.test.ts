import { expect, it } from 'vitest'
import { Lifetime } from '@superegotools/protocol'
import { Values } from '../src/values.ts'

it('drops a backed read after the last watcher leaves, even if another has joined', async () => {
  const values = new Values()
  const reads: ((value: number) => void)[] = []
  const backed = values.publishBacked('x.state', () => new Promise<number>((resolve) => reads.push(resolve)), 0, new Lifetime('test'))
  values.watch('x.state', 't', () => {}).stop()
  backed.changed('t', 2)
  const heard: unknown[] = []
  values.watch('x.state', 't', (value) => heard.push(value))
  reads[0]!(1)
  reads[1]!(2)
  await Promise.resolve()
  expect(heard).toEqual([2])
})
