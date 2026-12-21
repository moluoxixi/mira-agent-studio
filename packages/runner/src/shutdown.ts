// Stop producers before their dependencies. An optional component failing to
// close must never skip a later database flush or prevent releasing a lock.
type Close = () => void | Promise<void>
export async function closeInOrder(...steps: Close[]) {
  const failures: unknown[] = []
  for (const close of steps) {
    try {
      await close()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, '多个组件未正常关闭')
}
