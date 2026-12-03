// Self-check of the roll server (the Cloudflare worker runs the same core): node scripts/verify-roll-server.js
import assert from 'node:assert/strict'

import { expectedFaces, readFaces } from './read-trace.js'
import { simulateRoll } from '../server/roll-simulator.js'
import { retryAfterSeconds, takeToken } from '../workers/dice-roll/rateLimit.js'

const check = async (name, run) => {
	await run()
	console.log(`ok ${name}`)
}

await check('a seed repeats its frames', async () => {
	const [a, b] = [await simulateRoll({ notation: '2d20', seed: 's' }), await simulateRoll({ notation: '2d20', seed: 's' })]
	assert.equal(a.frames.data, b.frames.data)
})

await check('public options are held to their ranges', async () => {
	const huge = await simulateRoll({ notation: '1d6', width: 1e9, height: 1, scale: 1e9, frameRate: 1e9, delay: 1e9, mass: -5, settleTimeout: 1e12, maxDurationMs: 1e12 })
	assert.deepEqual(huge.metadata.config, { width: 2560, height: 600, scale: 10, frameRate: 60, delay: 100, settleTimeout: 10000 })
	assert.ok(huge.metadata.frame.durationMs <= 15000 + 100)
})

await check('dice and notation caps', async () => {
	await assert.rejects(simulateRoll({ notation: '101d6' }), /Maximum dice count is 100/)
	await assert.rejects(simulateRoll({ notation: `1d6${'+0'.repeat(120)}` }), /too long/)
	await assert.rejects(simulateRoll({ notation: Array(60).fill('1d6') }), /too long/)
})

await check('a client gets a burst of 30, then 1 a second', async () => {
	const at = 1000
	for (let i = 0; i < 30; i++) {
		assert.equal(takeToken('a', at), 0)
	}
	assert.equal(takeToken('a', at), 1)
	assert.equal(takeToken('b', at), 0)
	assert.equal(takeToken('a', at + 1000), 0)
	assert.equal(takeToken('a', at + 1000), 1)
})

await check('the binding can refuse, its failure does not, and an unnamed client is not limited', async () => {
	const from = ip => new Request('https://x/api/roll', { headers: ip ? { 'CF-Connecting-IP': ip } : {} })
	assert.equal(await retryAfterSeconds(from('c'), { ROLL_LIMITER: { limit: async () => ({ success: false }) } }), 60)
	assert.equal(await retryAfterSeconds(from('c'), { ROLL_LIMITER: { limit: async () => { throw new Error('down') } } }), 0)
	for (let i = 0; i < 100; i++) {
		assert.equal(await retryAfterSeconds(from()), 0)
	}
})

const ALL_DICE = '1d4+1d6+1d8+1d10+1d12+1d20+1d100'
const MESH_NAMES = { default: 'default', smooth: 'smoothDice' }

await check('each die is simulated and read on its own mesh family', async () => {
	for (const theme of ['default', 'smooth']) {
		const other = theme === 'default' ? 'smooth' : 'default'
		for (let i = 0; i < 10; i++) {
			const trace = await simulateRoll({ notation: ALL_DICE, theme, mesh: `d6:${other},d20:${other},d100:${other}`, seed: `m${i}` })
			const { renderDice } = trace.metadata
			assert.equal(renderDice.length, 8)
			for (const die of renderDice) {
				const key = die.auxiliary ? 'd100' : die.dieType
				const family = ['d6', 'd20', 'd100'].includes(key) ? other : theme
				assert.equal(die.theme, family, key)
				assert.equal(die.meshName, MESH_NAMES[family], key)
			}
			assert.deepEqual(readFaces(trace), expectedFaces(trace), `${theme} seed ${i}`)
		}
	}
})

await check('a bad mesh entry is refused', async () => {
	for (const mesh of ['d7:smooth', 'd6', 'd6:../x', 'd6:smooth:1']) {
		await assert.rejects(simulateRoll({ notation: '1d6', mesh }), /Invalid mesh entry/)
	}
	await assert.rejects(simulateRoll({ notation: '1d6', mesh: 'd6:nope' }))
})
