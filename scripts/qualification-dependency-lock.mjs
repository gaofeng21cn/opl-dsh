/** Project the standalone qualification runner's sole npm dependency from the repo lock. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
const yaml = { ...lock.packages['node_modules/yaml'] }
delete yaml.dev
if (
  !yaml.version ||
  !yaml.resolved ||
  !yaml.integrity ||
  yaml.dependencies ||
  yaml.optionalDependencies
)
  throw Error('Expected a locked standalone YAML parser')
const prefix = new URL('../dist/qualification-deps/', import.meta.url)
const name = 'opl-dsh-qualification-deps'
const root = { name, dependencies: { yaml: yaml.version } }
await mkdir(prefix, { recursive: true })
await writeFile(new URL('package.json', prefix), JSON.stringify({ ...root, private: true }))
await writeFile(
  new URL('package-lock.json', prefix),
  JSON.stringify({
    name,
    lockfileVersion: lock.lockfileVersion,
    packages: { '': root, 'node_modules/yaml': yaml },
  }),
)
