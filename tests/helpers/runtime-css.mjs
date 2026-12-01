import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { generate, parse, walk } from 'css-tree'

// Share the production CSS implementation with VM-based runtime tests.
const source = stripTypeScriptTypes(await readFile(new URL('../../src/utils/ai-code/css.ts', import.meta.url), 'utf8'))
export const { composeLessImports, getCompiledCssContent } = runInNewContext(source
  .replace(/^import .* from .*$/gm, '')
  .replace(/^export function /gm, 'function ')
  + '\n({ composeLessImports, getCompiledCssContent })', { generate, parse, walk })
