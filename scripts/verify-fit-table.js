// The replay camera: the whole recorded table lies inside the screen, whatever its shape.
import assert from 'node:assert/strict'
import { defaultFov, diceDistance, fitTableView } from '../src/components/world/fitTable.js'

const table = { width: 9.5 * 16 / 9 - 1, depth: 8.5 }
const screens = { '16:9': 16 / 9, '4:3': 4 / 3, square: 1, phone: 390 / 844, ultrawide: 32 / 9 }
for (const [name, aspect] of Object.entries(screens)) {
	const { turned, fov } = fitTableView(table, aspect)
	const halfHeight = diceDistance * Math.tan(fov / 2)
	const [across, down] = turned ? [table.depth, table.width] : [table.width, table.depth]
	assert.ok(down / 2 <= halfHeight + 1e-9 && across / 2 <= halfHeight * aspect + 1e-9, name)
	assert.ok(fov >= defaultFov, name)
	assert.equal(turned, aspect < 1, name)
}
// a wide screen keeps the ordinary view, give or take a hair
assert.ok(fitTableView(table, 16 / 9).fov < defaultFov * 1.03)
console.log(`replay camera fits ${Object.keys(screens).length} screen shapes`)
