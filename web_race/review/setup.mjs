// Keep even package-manager outputs inside the assigned review tree.
import {existsSync, readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
const pkg = JSON.parse(readFileSync('package.json'))
const deps = Object.entries({...pkg.dependencies, ...pkg.devDependencies})
if (deps.some(([name,v]) => {
  const file = 'review/node_modules/'+name+'/package.json'
  return !existsSync(file) || JSON.parse(readFileSync(file)).version !== v
})) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'install',
    '--prefix','review','--no-audit','--no-fund','--no-package-lock','--no-save','--cache','review/.npm',
    ...deps.map(([name,v])=>name+'@'+v)],{stdio:'inherit'})
  process.exit(result.status ?? 1)
}
