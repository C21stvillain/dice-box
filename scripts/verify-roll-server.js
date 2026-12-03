// Self-check of the roll server (the Cloudflare worker runs the same core): node scripts/verify-roll-server.js
import assert from 'node:assert/strict'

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
