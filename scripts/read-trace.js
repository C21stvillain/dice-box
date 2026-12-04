import { readFile } from 'node:fs/promises'

const root = new URL('../public/assets/dice-box/themes/', import.meta.url)
const readJson = async file => JSON.parse(await readFile(new URL(file, root)))
export const FAMILIES = ['default', 'smooth', 'smoothPip']
const configs = Object.fromEntries(await Promise.all(FAMILIES.map(async family => [family, await readJson(`${family}/theme.config.json`)])))
const meshes = Object.fromEntries(await Promise.all(FAMILIES.map(async family => [family, await readJson(`${family}/${configs[family].meshFile}`)])))

// The value on the collider face that points up (down for a d4) in the die's last frame.
const topFace = (family, dieType, [qx, qy, qz, qw]) => {
	const { positions: p, indices } = meshes[family].meshes.find(m => m.name === `${dieType}_collider`)
	const faces = meshes[family].colliderFaceMap[dieType]
	const [x, y, z, w] = [-qx, -qy, -qz, qw]
	const up = dieType === 'd4' ? -1 : 1
	const dir = [up * 2 * (x * y - w * z), up * (1 - 2 * (x * x + z * z)), up * 2 * (y * z + w * x)]
	let best = -Infinity
	let value
	for (let face = 0; face * 3 < indices.length; face++) {
		const [a, b, c] = [0, 1, 2].map(k => p.slice(3 * indices[face * 3 + k], 3 * indices[face * 3 + k] + 3))
		const [u, v] = [b, c].map(end => end.map((n, j) => n - a[j]))
		const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
		const outward = Math.sign(normal.reduce((sum, n, j) => sum + n * (a[j] + b[j] + c[j]), 0))
		const dot = outward * normal.reduce((sum, n, j) => sum + n * dir[j], 0) / Math.hypot(...normal)
		if (dot > best && faces[face] !== undefined) {
			best = dot
			value = faces[face]
		}
	}
	return { value: dieType === 'd10' && value === 0 ? 10 : value, upness: best }
}
const faceValue = (...die) => topFace(...die).value

export const lastPoses = trace => {
	const floats = new Float32Array(Uint8Array.from(Buffer.from(trace.frames.data, 'base64')).buffer)
	const { dieCount, frameCount, stride } = trace.metadata.frame
	return trace.metadata.renderDice.map((die, index) => {
		const base = ((frameCount - 1) * dieCount + index) * stride
		return { die, position: Array.from(floats.slice(base + 1, base + 4)), quaternion: Array.from(floats.slice(base + 4, base + 8)) }
	})
}

// Whether every die ends within 5 degrees of flat; a leaning one has no single top face to compare.
export const restsFlat = trace => lastPoses(trace).every(({ die, quaternion }) =>
	topFace(die.theme, die.auxiliary || !meshes[die.theme].colliderFaceMap[die.dieType] ? 'd10' : die.dieType, quaternion).upness > Math.cos(5 * Math.PI / 180))

// What each rolled die shows at rest, and what the roll recorded for it.
export const readFaces = trace => lastPoses(trace).map(({ die, quaternion }) => {
	if (die.auxiliary) {
		return faceValue(die.theme, 'd10', quaternion) % 10
	}
	if (die.dieType !== 'd100') {
		return faceValue(die.theme, die.dieType, quaternion)
	}
	// a mesh without its own percentile die throws its d10, read in tens
	return meshes[die.theme].colliderFaceMap.d100
		? faceValue(die.theme, 'd100', quaternion) % 100
		: faceValue(die.theme, 'd10', quaternion) % 10 * 10
})

export const expectedFaces = trace => trace.metadata.renderDice.map(die => {
	const value = trace.metadata.rolls.find(roll => roll.rollId === die.resultRollId).value
	if (die.dieType === 'd100' && !die.auxiliary) {
		// 100 is 00 and 0
		return (value - value % 10) % 100
	}
	return die.auxiliary ? value % 10 : value
})
