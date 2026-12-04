// Self-check of the roll server (the Cloudflare worker runs the same core): node scripts/verify-roll-server.js
import assert from 'node:assert/strict'

import { FAMILIES, expectedFaces, readFaces, restsFlat } from './read-trace.js'
import { simulateRoll } from '../server/roll-simulator.js'
import { percentileValue } from '../src/helpers/percentile.js'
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
const MESH_NAMES = { default: 'default', smooth: 'smoothDice', smoothPip: 'smoothPipDice' }

await check('each die is simulated and read on its own mesh family', async () => {
	for (const [index, theme] of FAMILIES.entries()) {
		const other = FAMILIES[(index + 1) % FAMILIES.length]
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

await check('a percentile roll is its tens plus its ones, and 00 with 0 is 100', async () => {
	assert.equal(percentileValue(0, 0), 100)
	assert.equal(percentileValue(0, 10), 100)
	assert.equal(percentileValue(90, 10), 90)
	assert.equal(percentileValue(0, 7), 7)
	for (const theme of FAMILIES) {
		let doubleZeros = 0
		for (let i = 0; i < 400; i++) {
			const trace = await simulateRoll({ notation: '1d100', theme, seed: `p${i}` })
			if (!restsFlat(trace)) continue
			const [tens, ones] = readFaces(trace)
			const { value } = trace.metadata.rolls[0]
			assert.equal(value, (tens + ones % 10) || 100, `${theme} seed p${i}`)
			assert.equal(trace.metadata.finalResult.value, value)
			if (tens === 0 && ones % 10 === 0) doubleZeros++
		}
		assert.ok(doubleZeros, `${theme}: no 00 and 0 among the seeds`)
	}
})

await check('dice do not freeze leaning', async () => {
	for (const theme of FAMILIES) {
		for (const notation of ['1d4', '1d6', '1d8', '1d10', '1d12', '1d20']) {
			let leaning = 0
			for (let i = 0; i < 100; i++) {
				if (!restsFlat(await simulateRoll({ notation, theme, seed: `t${i}` }))) leaning++
			}
			assert.ok(leaning <= 3, `${theme} ${notation}: ${leaning} of 100 leaning`)
		}
	}
})

await check('an exploded die gets its own time to be thrown', async () => {
	for (const [notation, dice, seeds] of [['1d6!', 1, 300], ['6d6!', 6, 300], ['20d6!', 20, 20]]) {
		let longest = 0
		for (let i = 0; i < seeds; i++) {
			const trace = await simulateRoll({ notation, seed: `t${i}` })
			const values = trace.metadata.rolls.map(roll => roll.value)
			assert.equal(values.length, dice + values.filter(value => value === 6).length, `${notation} seed t${i}`)
			assert.equal(trace.metadata.finalResult.value, values.reduce((sum, value) => sum + value, 0))
			longest = Math.max(longest, trace.metadata.frame.durationMs)
		}
		if (dice > 1) assert.ok(longest > 10000, `${notation}: no chain outlasted one throw's time`)
	}
	// a chain that cannot end inside the ceiling says so
	await assert.rejects(simulateRoll({ notation: '20d6!>2', seed: 't0' }), /still rerolling or exploding/)
})

await check('a bad mesh entry is refused', async () => {
	for (const mesh of ['d7:smooth', 'd6', 'd6:../x', 'd6:smooth:1']) {
		await assert.rejects(simulateRoll({ notation: '1d6', mesh }), /Invalid mesh entry/)
	}
	await assert.rejects(simulateRoll({ notation: '1d6', mesh: 'd6:nope' }))
})

await check('a die takes its named profile and size, and the recording says so', async () => {
	const plain = await simulateRoll({ notation: '1d20+1d6', seed: 'p' })
	const named = await simulateRoll({ notation: '1d20+1d6', seed: 'p', profile: 'd20:default', dieScale: 'd20:1' })
	assert.equal(named.frames.data, plain.frames.data)
	assert.ok(named.metadata.renderDice.every(die => !('physicsProfile' in die) && !('dieScale' in die)))

	const tuned = await simulateRoll({ notation: '1d20+1d6', seed: 'p', profile: 'd20:stone', dieScale: 'd20:9' })
	assert.notEqual(tuned.frames.data, plain.frames.data)
	const [d20, d6] = tuned.metadata.renderDice
	assert.deepEqual([d20.physicsProfile, d20.dieScale], ['stone', 2])
	assert.deepEqual([d6.physicsProfile, d6.dieScale], [undefined, undefined])
	for (const name of ['stone', 'metal', 'wood', 'light']) {
		const trace = await simulateRoll({ notation: ALL_DICE, seed: name, profile: ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'].map(die => `${die}:${name}`).join(','), dieScale: 'd20:1.6' })
		assert.equal(trace.metadata.timedOut, false, name)
		assert.deepEqual(readFaces(trace), expectedFaces(trace), name)
	}
})

await check('a profile or size nobody named is refused', async () => {
	await assert.rejects(simulateRoll({ notation: '1d6', profile: 'd6:lead' }), /Invalid profile entry/)
	await assert.rejects(simulateRoll({ notation: '1d6', profile: 'd6:constructor' }), /Invalid profile entry/)
	await assert.rejects(simulateRoll({ notation: '1d6', dieScale: 'd6:big' }), /Invalid dieScale entry/)
})
