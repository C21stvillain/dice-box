// The reflection mask patches Babylon's shader text; a Babylon upgrade must not break that silently.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { maskReflectionShader } from '../src/helpers/reflectionMask.js'

const shader = readFileSync(new URL('../node_modules/@babylonjs/core/Shaders/default.fragment.js', import.meta.url), 'utf8')
const masked = maskReflectionShader(shader)
assert.equal(masked.split('reflectionMaskSampler').length, 2)
for (const declared of ['vDiffuseUV', 'uvOffset', 'reflectionColor']) {
	assert.ok(shader.includes(declared) || readFileSync(new URL('../node_modules/@babylonjs/core/Shaders/ShadersInclude/bumpFragment.js', import.meta.url), 'utf8').includes(declared), declared)
}
assert.throws(() => maskReflectionShader('void main(){}'), /nowhere to go/)
console.log('reflection mask fits the Babylon shader')
