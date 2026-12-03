// Self-check of the roll server (the Cloudflare worker runs the same core): node scripts/verify-roll-server.js
import assert from 'node:assert/strict'

import { simulateRoll } from '../server/roll-simulator.js'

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
