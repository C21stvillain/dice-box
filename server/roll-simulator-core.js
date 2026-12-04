import {
	computeFinalResult,
	parseRollNotationInput,
	runParserWithPhysicalRolls,
} from '../src/parser/roll20Adapter.js'
import { percentileValue } from '../src/helpers/percentile.js'

export const defaultRollOptions = {
	width: 1920,
	height: 1080,
	frameRate: 60,
	size: 9.5,
	startingHeight: 8,
	spinForce: 6,
	throwForce: 5,
	gravity: 1,
	mass: 1,
	friction: .8,
	restitution: .1,
	linearDamping: .5,
	angularDamping: .4,
	settleTimeout: 5000,
	scale: 5,
	delay: 10,
	theme: 'default',
	themeColor: '#2e8555',
	maxDurationMs: 10000,
	maxNotationLength: 200,
	maxDiceCount: 100,
	maxSides: 100,
	maxRerollDepth: 100,
}

// When a die may freeze. A flat one stops the instant it is still. One that has all but stopped while
// leaning (an edge, a wall, another die, mid-rock) is tipped on toward the face it shows, at most
// `maxTips` times, each harder than the last. Measured on 2000 seeds: under 0.1% of any die type
// thrown alone ends leaning and 1.8% of the dice in a 12d20; those throws run over 4 s less often
// than before it. A crowd of 20 or more can take up to a second longer.
// `maxDurationMs` is the time one throw gets. A reroll or exploded die is thrown after the others rest,
// so each one starts that time again, up to this much recording in all. A recording costs memory by
// frames times dice, so a crowd gets less.
const maxChainMs = 60000
const maxChainDieFrames = 150000

const stopRule = {
	flatCos: Math.cos(4 * Math.PI / 180),
	// leaning: "all but stopped" speeds, and how many frames in a row before the tip
	tipSpeed: .1,
	tipSpin: .15,
	calmFrames: 8,
	maxTips: 4,
	// the tip: turn, hop along the table and up
	spin: 3,
	push: .5,
	lift: .3,
	// how strongly the hop leans to the middle of the table, and how near a die counts as touching
	centre: 2,
	touching: 1.2,
	// a leaning die may run this far past `settleTimeout`; a tipped one stops as soon as it is flat and slow
	extraMs: 1000,
	restSpeed: .3,
	restSpin: .6,
}

// Callers of the public roll API choose these, so each is held to a range a real table can use.
export const optionRanges = {
	width: [600, 2560],
	height: [600, 1440],
	frameRate: [24, 60],
	delay: [0, 100],
	scale: [2, 10],
	mass: [.1, 10],
	gravity: [0, 10],
	spinForce: [0, 20],
	throwForce: [0, 20],
	settleTimeout: [500, 10000],
	maxDurationMs: [1000, 15000],
}

const clamp = (value, [min, max]) => Math.max(min, Math.min(value, max))

const clampOptions = options => {
	for (const [key, range] of Object.entries(optionRanges)) {
		const value = Number(options[key])
		options[key] = clamp(Number.isFinite(value) ? value : defaultRollOptions[key], range)
	}
	return options
}

// How a die of a theme moves. A named profile overrides the roll's own options for that die; callers
// pick a name, never numbers. `default` is the roll's options unchanged.
export const physicsProfiles = {
	default: {},
	stone: { mass: 4, gravity: 2, spinForce: 4, throwForce: 4, friction: .9, restitution: .05 },
	metal: { mass: 3, gravity: 1.6, spinForce: 5, throwForce: 5, friction: .6, restitution: .3 },
	wood: { mass: 1.6, gravity: 1.2, spinForce: 5, throwForce: 5, friction: .9, restitution: .25 },
	light: { mass: .4, gravity: .7, spinForce: 7, throwForce: 3, restitution: .6, linearDamping: .45, angularDamping: .35 },
}
// A die's size relative to the roll's `scale`.
export const dieScaleRange = [.6, 2]

// Per-die settings are keyed by the die the player picked a theme for; a percentile die's
// ones die belongs to the d100.
const dieKeys = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100']

// `d6:default,d20:smooth` -> { d6: 'default', d20: 'smooth' }. `read` returns undefined to refuse a value.
const parseByDie = (text, name, read) => Object.fromEntries((text ? String(text).split(',') : []).map(entry => {
	const [die, raw, ...rest] = entry.split(':')
	const value = raw === undefined ? undefined : read(raw)
	if (!dieKeys.includes(die) || value === undefined || rest.length) {
		const error = new Error(`Invalid ${name} entry '${entry}'.`)
		error.statusCode = 400
		throw error
	}
	return [die, value]
}))

const hashSeed = seed => {
	let hash = 2166136261
	const seedString = String(seed)
	for (let i = 0; i < seedString.length; i++) {
		hash ^= seedString.charCodeAt(i)
		hash = Math.imul(hash, 16777619)
	}
	return hash >>> 0
}

const seededRandom = seed => {
	let state = hashSeed(seed)
	return () => {
		state += 0x6D2B79F5
		let t = state
		t = Math.imul(t ^ t >>> 15, t | 1)
		t ^= t + Math.imul(t ^ t >>> 7, t | 61)
		return ((t ^ t >>> 14) >>> 0) / 4294967296
	}
}

const randomRange = (random, min, max) => min + (max - min) * random()

const randomInt = (random, min, max) => Math.floor(randomRange(random, min, max + 1))

const hexToRGB = hex => {
	let value = hex.slice(hex.startsWith('#') ? 1 : 0)
	if (value.length === 3) {
		value = [...value].map(char => char + char).join('')
	}
	const int = parseInt(value, 16)
	return {
		r: int >>> 16,
		g: (int & 0x00ff00) >>> 8,
		b: int & 0x0000ff,
	}
}

const getColorSuffix = (themeData, themeColor) => {
	if (themeData.material?.type !== 'color') {
		return ''
	}
	const color = hexToRGB(themeColor)
	return ((color.r * 0.299 + color.g * 0.587 + color.b * 0.114) > 175) ? '_dark' : '_light'
}

export const parseRollNotation = (input, diceAvailable = [], options = {}) => (
	parseRollNotationInput(input, diceAvailable, options).diceGroups
)

const normalizeDieType = sides => Number.isInteger(sides) ? `d${sides}` : sides

const normalizeSides = sides => {
	if (sides === '100') {
		return { sides: 100, data: 'single' }
	}
	if (typeof sides === 'string' && /^d[1-9][0-9]{0,2}$/i.test(sides)) {
		return { sides: parseInt(sides.replace(/\D/g, ''), 10) }
	}
	return { sides }
}

const buildRollData = ({ parsedNotation, lookFor, delay }) => {
	const groups = []
	const rolls = []
	const renderDice = []
	let groupIndex = 0
	let rollIndex = 0
	let idIndex = 0
	let collectionId = 0
	let newStartPoint = true
	let primaryIndex = 0

	parsedNotation.forEach(notation => {
		const groupId = groupIndex++
		const normalized = normalizeSides(notation.sides)
		const sides = normalized.sides
		const data = notation.data || normalized.data
		const dieType = normalizeDieType(sides)

		const { theme, themeColor, meshName, colorSuffix, look } = lookFor(dieType)

		const group = {
			id: groupId,
			qty: notation.qty,
			sides,
			modifier: notation.modifier || 0,
			notation: notation.notation,
			rolls: [],
		}

		for (let i = 0; i < notation.qty; i++) {
			const rollId = rollIndex++
			const id = idIndex++
			const roll = {
				sides,
				data,
				dieType,
				groupId,
				collectionId,
				rollId,
				id,
				theme,
				themeColor,
				meshName,
				...look,
			}
			rolls.push(roll)
			group.rolls.push(roll)

			renderDice.push({
				...roll,
				auxiliary: false,
				resultRollId: rollId,
				colorSuffix,
				delayMs: primaryIndex * delay,
				newStartPoint,
			})

			if (sides === 100 && data !== 'single') {
				renderDice.push({
					...roll,
					id: id + 10000,
					sides: 10,
					dieType: 'd10',
					auxiliary: true,
					auxiliaryType: 'd100-ones',
					resultRollId: rollId,
					colorSuffix,
					delayMs: primaryIndex * delay,
					newStartPoint: false,
				})
			}

			newStartPoint = false
			primaryIndex++
		}

		groups.push(group)
	})

	return { groups, rolls, renderDice }
}

const appendRequestedRollData = ({ requestedRoll, groups, rolls, renderDice, lookFor, delay, elapsed }) => {
	const groupId = groups.length
	const rollId = rolls.length
	const id = rolls.length
	const sides = requestedRoll.sides === 'fate' ? 'fate' : requestedRoll.sides
	const dieType = normalizeDieType(sides)
	const { theme, themeColor, meshName, colorSuffix, look } = lookFor(dieType)

	const group = {
		id: groupId,
		qty: 1,
		sides,
		modifier: 0,
		notation: requestedRoll.sides === 'fate' ? '1dF' : `1d${requestedRoll.sides}`,
		reroll: true,
		rolls: [],
	}
	const roll = {
		sides,
		data: undefined,
		dieType,
		groupId,
		collectionId: 0,
		rollId,
		id,
		theme,
		themeColor,
		meshName,
		...look,
		reroll: true,
	}

	rolls.push(roll)
	group.rolls.push(roll)
	groups.push(group)

	renderDice.push({
		...roll,
		auxiliary: false,
		resultRollId: rollId,
		colorSuffix,
		delayMs: elapsed + delay,
		newStartPoint: true,
	})

	if (sides === 100) {
		renderDice.push({
			...roll,
			id: id + 10000,
			sides: 10,
			dieType: 'd10',
			auxiliary: true,
			auxiliaryType: 'd100-ones',
			resultRollId: rollId,
			colorSuffix,
			delayMs: elapsed + delay,
			newStartPoint: false,
		})
	}

	return group
}

const computeGravity = (gravity = defaultRollOptions.gravity, mass = defaultRollOptions.mass) => gravity === 0 ? 0 : gravity + mass / 3
const computeMass = (mass = defaultRollOptions.mass) => 1 + mass / 3
const computeSpin = (spin = defaultRollOptions.spinForce, spinScale = 40) => spin / spinScale
const computeThrowForce = (throwForce = defaultRollOptions.throwForce, mass = defaultRollOptions.mass, scale = defaultRollOptions.scale) => throwForce / 2 / mass * (1 + scale / 6)
const computeStartingHeight = (height = defaultRollOptions.startingHeight) => height < 1 ? 1 : height

// The engine's own units for one set of options.
const toPhysics = options => ({
	...options,
	gravity: computeGravity(options.gravity, options.mass),
	mass: computeMass(options.mass),
	spinForce: computeSpin(options.spinForce),
	throwForce: computeThrowForce(options.throwForce, options.mass, options.scale),
	startingHeight: computeStartingHeight(options.startingHeight),
})

const createPhysicsContext = ({ Ammo, themes, options, random }) => {
	const config = toPhysics(options)
	// the settings one die is thrown with: the roll's, or its profile and size over them
	const configFor = ({ physicsProfile, dieScale = 1 }) => physicsProfile || dieScale !== 1
		? toPhysics({ ...options, ...physicsProfiles[physicsProfile], scale: options.scale * dieScale })
		: config
	const aspect = options.width / options.height
	const tmpBtTrans = new Ammo.btTransform()
	const colliders = {}
	const hulls = new Map()
	const boxParts = []

	const temps = []
	const keep = object => (temps.push(object), object)
	const vec = (x, y, z) => keep(new Ammo.btVector3(x, y, z))

	const rigidBodies = []
	const collisionShapes = []
	const motionStates = []
	const constructionInfos = []
	const transforms = []
	let collisionConfiguration
	let dispatcher
	let broadphase
	let solver

	const setStartPosition = () => {
		const edgeOffset = .5
		const xMin = config.size * aspect / 2 - edgeOffset
		const xMax = config.size * aspect / -2 + edgeOffset
		const yMin = config.size / 2 - edgeOffset
		const yMax = config.size / -2 + edgeOffset
		const xEnvelope = randomRange(random, xMin, xMax)
		const yEnvelope = randomRange(random, yMin, yMax)
		const tossFromTop = Math.round(random())
		const tossFromLeft = Math.round(random())
		const tossX = Math.round(random())

		config.startPosition = [
			tossX ? xEnvelope : tossFromLeft ? xMax : xMin,
			config.startingHeight,
			tossX ? tossFromTop ? yMax : yMin : yEnvelope,
		]
	}

	const createConvexHull = (mesh, scale) => {
		const convexMesh = new Ammo.btConvexHullShape()
		// The collider meshes repeat each corner once per triangle (2.5-5 times); every contact test scans all the
		// hull's points, so each corner goes in once. The hull, and so every recording, is the same.
		const seen = new Set()
		for (let i = 0; i < mesh.positions.length; i += 3) {
			const key = `${mesh.positions[i]},${mesh.positions[i + 1]},${mesh.positions[i + 2]}`
			if (seen.has(key)) continue
			seen.add(key)
			convexMesh.addPoint(vec(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]), true)
		}
		convexMesh.setLocalScaling(vec(mesh.scaling[0] * scale, mesh.scaling[1] * scale, mesh.scaling[2] * scale))
		collisionShapes.push(convexMesh)
		return convexMesh
	}

	themes.forEach(themeData => themeData.colliders.forEach(model => {
		colliders[`${themeData.meshName}_${model.name}`] = model
	}))

	// one hull per collider and size, shared by the dice that use it
	const hullFor = (key, scale) => {
		const cacheKey = `${key}@${scale}`
		if (!hulls.has(cacheKey)) {
			hulls.set(cacheKey, createConvexHull(colliders[key], scale))
		}
		return hulls.get(cacheKey)
	}

	const createRigidBody = (collisionShape, params) => {
		const {
			mass = .1,
			collisionFlags = 0,
			pos = [0, 0, 0],
			quat = [
				randomRange(random, -1.5, 1.5),
				randomRange(random, -1.5, 1.5),
				randomRange(random, -1.5, 1.5),
				-1,
			],
			friction = config.friction,
			restitution = config.restitution,
			linearDamping = config.linearDamping,
			angularDamping = config.angularDamping,
		} = params

		const transform = new Ammo.btTransform()
		transform.setIdentity()
		transform.setOrigin(vec(pos[0], pos[1], pos[2]))
		transform.setRotation(keep(new Ammo.btQuaternion(quat[0], quat[1], quat[2], quat[3])))
		transforms.push(transform)

		const motionState = new Ammo.btDefaultMotionState(transform)
		motionStates.push(motionState)
		const localInertia = vec(0, 0, 0)
		if (mass > 0) {
			collisionShape.calculateLocalInertia(mass, localInertia)
		}
		const rbInfo = new Ammo.btRigidBodyConstructionInfo(mass, motionState, collisionShape, localInertia)
		constructionInfos.push(rbInfo)
		const rigidBody = new Ammo.btRigidBody(rbInfo)
		rigidBodies.push(rigidBody)

		if (mass > 0) {
			rigidBody.setActivationState(4)
		}
		rigidBody.setCollisionFlags(collisionFlags)
		rigidBody.setFriction(friction)
		rigidBody.setRestitution(restitution)
		rigidBody.setDamping(linearDamping, angularDamping)

		return rigidBody
	}

	const setupPhysicsWorld = () => {
		collisionConfiguration = new Ammo.btDefaultCollisionConfiguration()
		broadphase = new Ammo.btDbvtBroadphase()
		solver = new Ammo.btSequentialImpulseConstraintSolver()
		dispatcher = new Ammo.btCollisionDispatcher(collisionConfiguration)
		const world = new Ammo.btDiscreteDynamicsWorld(dispatcher, broadphase, solver, collisionConfiguration)
		world.setGravity(vec(0, -9.81 * config.gravity, 0))
		return world
	}

	const physicsWorld = setupPhysicsWorld()

	const addBoxPart = (id, origin, shape) => {
		const localInertia = vec(0, 0, 0)
		const transform = new Ammo.btTransform()
		transform.setIdentity()
		transform.setOrigin(vec(origin[0], origin[1], origin[2]))
		transforms.push(transform)
		const motionState = new Ammo.btDefaultMotionState(transform)
		motionStates.push(motionState)
		const info = new Ammo.btRigidBodyConstructionInfo(0, motionState, shape, localInertia)
		constructionInfos.push(info)
		const body = new Ammo.btRigidBody(info)
		rigidBodies.push(body)
		body.id = id
		body.setFriction(config.friction)
		body.setRestitution(config.restitution)
		physicsWorld.addRigidBody(body)
		boxParts.push(body)
	}

	const addBoxToWorld = () => {
		const size = config.size
		const height = config.startingHeight + 10
		const boxBottom = new Ammo.btBoxShape(vec(size * aspect, 1, size))
		const boxTop = new Ammo.btBoxShape(vec(size * aspect, 1, size))
		const wallNorth = new Ammo.btBoxShape(vec(size * aspect, height, 1))
		const wallSouth = new Ammo.btBoxShape(vec(size * aspect, height, 1))
		const wallEast = new Ammo.btBoxShape(vec(1, height, size))
		const wallWest = new Ammo.btBoxShape(vec(1, height, size))
		collisionShapes.push(boxBottom, boxTop, wallNorth, wallSouth, wallEast, wallWest)
		addBoxPart('box_bottom', [0, -.5, 0], boxBottom)
		addBoxPart('box_top', [0, height - .5, 0], boxTop)
		addBoxPart('box_wall_north', [0, 0, (size / -2) - .5], wallNorth)
		addBoxPart('box_wall_south', [0, 0, (size / 2) + .5], wallSouth)
		addBoxPart('box_wall_east', [(size * aspect / -2) - .5, 0, 0], wallEast)
		addBoxPart('box_wall_west', [(size * aspect / 2) + .5, 0, 0], wallWest)
	}

	const rollDie = (die, own) => {
		die.setLinearVelocity(vec(
			randomRange(random, -config.startPosition[0] * .5, -config.startPosition[0] * own.throwForce),
			randomRange(random, -config.startPosition[1], -config.startPosition[1] * 2),
			randomRange(random, -config.startPosition[2] * .5, -config.startPosition[2] * own.throwForce),
		))

		const flippy = random() > .5 ? 1 : -1
		const spinny = randomRange(random, own.spinForce * .5, own.spinForce)
		const force = vec(spinny * flippy, spinny * -flippy, spinny * flippy)
		const scale = Math.abs(own.scale - 1) + own.scale * own.scale * (die.mass / own.mass) * .75
		die.applyImpulse(force, vec(scale, scale, scale))
	}

	const addDie = renderDie => {
		if (renderDie.newStartPoint) {
			setStartPosition()
		}
		const dieType = normalizeDieType(renderDie.sides)
		const key = `${renderDie.meshName}_${dieType}_collider`
		const collider = colliders[key]
		if (!collider) {
			throw new Error(`No collider found for ${dieType}.`)
		}
		const own = configFor(renderDie)
		const colliderMass = collider.physicsMass || .1
		const mass = colliderMass * own.mass * own.scale
		const body = createRigidBody(hullFor(key, own.scale), {
			mass,
			pos: config.startPosition,
			friction: own.friction,
			restitution: own.restitution,
			linearDamping: own.linearDamping,
			angularDamping: own.angularDamping,
		})
		body.id = renderDie.id
		body.calm = 0
		body.tips = 0
		body.timeout = config.settleTimeout
		body.mass = mass
		physicsWorld.addRigidBody(body)
		// after adding: the world hands every new body its own gravity
		if (own.gravity !== config.gravity) {
			body.setGravity(vec(0, -9.81 * own.gravity, 0))
		}
		rollDie(body, own)
		return body
	}

	const tip = (body, [x, z], { normal, up }, strength) => {
		// the turn that carries `normal` to the vertical, and a hop the way `[x, z]` points
		const axis = [-normal[2] * up, 0, normal[0] * up]
		const turn = stopRule.spin * strength / (Math.hypot(...axis) || 1)
		const away = stopRule.push * strength
		body.activate(true)
		body.setAngularVelocity(vec(axis[0] * turn, 0, axis[2] * turn))
		body.setLinearVelocity(vec(x * away, stopRule.lift * strength, z * away))
	}

	const getTransform = body => {
		const motionState = body.getMotionState()
		if (!motionState) {
			return null
		}
		motionState.getWorldTransform(tmpBtTrans)
		const p = tmpBtTrans.getOrigin()
		const q = tmpBtTrans.getRotation()
		return {
			position: [p.x(), p.y(), p.z()],
			quaternion: [q.x(), q.y(), q.z(), q.w()],
		}
	}

	setStartPosition()
	addBoxToWorld()

	const cleanup = () => {
		for (const body of rigidBodies) {
			try { physicsWorld.removeRigidBody(body) } catch (e) {}
		}
		for (const body of rigidBodies) {
			try { Ammo.destroy(body) } catch (e) {}
		}
		for (const ms of motionStates) {
			try { Ammo.destroy(ms) } catch (e) {}
		}
		for (const ci of constructionInfos) {
			try { Ammo.destroy(ci) } catch (e) {}
		}
		for (const t of transforms) {
			try { Ammo.destroy(t) } catch (e) {}
		}
		for (const shape of collisionShapes) {
			try { Ammo.destroy(shape) } catch (e) {}
		}
		try { Ammo.destroy(physicsWorld) } catch (e) {}
		for (const object of [solver, broadphase, dispatcher, ...temps]) {
			try { Ammo.destroy(object) } catch (e) {}
		}
		try { Ammo.destroy(collisionConfiguration) } catch (e) {}
		try { Ammo.destroy(tmpBtTrans) } catch (e) {}
	}

	return {
		Ammo,
		config,
		physicsWorld,
		addDie,
		getTransform,
		tip,
		vec,
		cleanup,
	}
}

const normalizeQuaternion = q => {
	const length = Math.hypot(q[0], q[1], q[2], q[3]) || 1
	return [q[0] / length, q[1] / length, q[2] / length, q[3] / length]
}

const invertQuaternion = q => {
	const normalized = normalizeQuaternion(q)
	return [-normalized[0], -normalized[1], -normalized[2], normalized[3]]
}

const rotateVector = (v, q) => {
	const [x, y, z] = v
	const [qx, qy, qz, qw] = normalizeQuaternion(q)
	const tx = 2 * (qy * z - qz * y)
	const ty = 2 * (qz * x - qx * z)
	const tz = 2 * (qx * y - qy * x)

	return [
		x + qw * tx + (qy * tz - qz * ty),
		y + qw * ty + (qz * tx - qx * tz),
		z + qw * tz + (qx * ty - qy * tx),
	]
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a, b) => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

const intersectRayTriangle = (direction, v0, v1, v2) => {
	const epsilon = 1e-8
	const edge1 = sub(v1, v0)
	const edge2 = sub(v2, v0)
	const h = cross(direction, edge2)
	const a = dot(edge1, h)
	if (a > -epsilon && a < epsilon) {
		return null
	}
	const f = 1 / a
	const s = [-v0[0], -v0[1], -v0[2]]
	const u = f * dot(s, h)
	if (u < 0 || u > 1) {
		return null
	}
	const q = cross(s, edge1)
	const v = f * dot(direction, q)
	if (v < 0 || u + v > 1) {
		return null
	}
	const t = f * dot(edge2, q)
	return t > epsilon ? t : null
}

// The outward normal of every numbered face, per collider.
const faceNormalCache = new WeakMap()
const faceNormals = (themeData, dieType) => {
	const collider = themeData.colliders.find(model => model.name === `${dieType}_collider`)
	let normals = faceNormalCache.get(collider)
	if (!normals) {
		normals = []
		const faceMap = themeData.colliderFaceMap[dieType]
		for (let i = 0; i < collider.indices.length; i += 3) {
			if (faceMap[i / 3] === undefined) {
				continue
			}
			const [a, b, c] = [0, 1, 2].map(k => collider.positions.slice(collider.indices[i + k] * 3, collider.indices[i + k] * 3 + 3))
			const normal = cross(sub(b, a), sub(c, a))
			const length = Math.hypot(...normal) * Math.sign(dot(normal, [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]))
			normals.push(normal.map(value => value / length))
		}
		faceNormalCache.set(collider, normals)
	}
	return normals
}

// How the die stands against the face it would be read by (down-facing on a d4): the cosine of its
// lean and that face's normal in world space.
const leanOf = ({ renderDie, state, themeData }) => {
	const up = renderDie.dieType === 'd4' && themeData.d4FaceDown ? -1 : 1
	let best = { cos: -Infinity }
	for (const local of faceNormals(themeData, renderDie.dieType)) {
		const normal = rotateVector(local, state.quaternion)
		if (normal[1] * up > best.cos) {
			best = { cos: normal[1] * up, normal, up }
		}
	}
	return best
}

// Which way along the table is clear for a leaning die: off the dice it touches, and toward the middle.
const clearOf = ({ id, position: [x, , z] }, states) => {
	// a die not thrown yet has no body, and its placeholder position is not on the table
	const middle = Math.hypot(x, z) || 1
	let dx = -x / middle * stopRule.centre
	let dz = -z / middle * stopRule.centre
	for (const other of states) {
		const [ox, , oz] = other.position
		const gap = Math.hypot(x - ox, z - oz)
		if (other.body && other.id !== id && gap > 0 && gap < stopRule.touching) {
			dx += (x - ox) / gap
			dz += (z - oz) / gap
		}
	}
	const length = Math.hypot(dx, dz) || 1
	return [dx / length, dz / length]
}

const resolveDieValue = ({ renderDie, state, themeData }) => {
	const collider = themeData.colliders.find(model => model.name === `${renderDie.dieType}_collider`)
	const faceMap = themeData.colliderFaceMap[renderDie.dieType]
	if (!collider || !faceMap) {
		throw new Error(`No face map found for ${renderDie.dieType}.`)
	}

	const worldDirection = renderDie.dieType === 'd4' && themeData.d4FaceDown ? [0, -1, 0] : [0, 1, 0]
	const localDirection = rotateVector(worldDirection, invertQuaternion(state.quaternion))
	let nearest = Infinity
	let faceId = null

	for (let i = 0; i < collider.indices.length; i += 3) {
		const indices = [collider.indices[i], collider.indices[i + 1], collider.indices[i + 2]]
		const vertices = indices.map(index => {
			const offset = index * 3
			return [
				collider.positions[offset],
				collider.positions[offset + 1],
				collider.positions[offset + 2],
			]
		})
		const hit = intersectRayTriangle(localDirection, vertices[0], vertices[1], vertices[2])
		if (hit !== null && hit < nearest) {
			nearest = hit
			faceId = i / 3
		}
	}

	if (faceId === null || faceMap[faceId] === undefined) {
		throw new Error(`Unable to resolve ${renderDie.dieType} result from final frame.`)
	}

	const value = faceMap[faceId]
	return renderDie.dieType === 'd10' && renderDie.sides === 10 && value === 0 ? 10 : value
}

export const encodeFrames = frameData => {
	const bytes = new Uint8Array(frameData.buffer, frameData.byteOffset, frameData.byteLength)
	if (typeof Buffer !== 'undefined') {
		return Buffer.from(bytes).toString('base64')
	}
	let binary = ''
	const chunkSize = 0x8000
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
	}
	return btoa(binary)
}

export const simulateRollWithLoaders = async ({
	notation,
	theme = defaultRollOptions.theme,
	themeColor = defaultRollOptions.themeColor,
	seed,
	getAmmo,
	loadThemeData,
	...incomingOptions
}) => {
	if (!notation || (Array.isArray(notation) && notation.length === 0)) {
		const error = new Error('Missing required roll notation. Use ?notation=2d20 or ?dice=2d6.')
		error.statusCode = 400
		throw error
	}

	// the notation as a whole, whether it came as one string or as repeated `dice` params
	if (String(notation).length > defaultRollOptions.maxNotationLength) {
		const error = new Error(`Roll notation is too long. Maximum length is ${defaultRollOptions.maxNotationLength} characters.`)
		error.statusCode = 400
		throw error
	}

	const cleanIncomingOptions = Object.fromEntries(Object.entries(incomingOptions).filter(([, value]) => value !== undefined))
	const options = clampOptions({
		...defaultRollOptions,
		...cleanIncomingOptions,
		theme,
		themeColor,
	})

	if (typeof getAmmo !== 'function' || typeof loadThemeData !== 'function') {
		throw new Error('simulateRollWithLoaders requires getAmmo and loadThemeData loader functions.')
	}

	const random = seed === undefined || seed === null || seed === '' ? Math.random : seededRandom(seed)
	// `theme` names the mesh family of every die that `mesh` does not
	const meshByDie = parseByDie(options.mesh, 'mesh', name => /^[\w-]+$/.test(name) ? name : undefined)
	const profileByDie = parseByDie(options.profile, 'profile', name => Object.hasOwn(physicsProfiles, name) ? name : undefined)
	const scaleByDie = parseByDie(options.dieScale, 'dieScale', text => Number(text) > 0 ? clamp(Number(text), dieScaleRange) : undefined)
	const families = [...new Set([theme, ...Object.values(meshByDie)])]
	const [Ammo, ...themes] = await Promise.all([
		getAmmo(),
		...families.map(family => loadThemeData({ theme: family })),
	])
	const themeByName = Object.fromEntries(families.map((family, index) => [family, themes[index]]))
	const themeData = themeByName[theme]
	const lookFor = dieType => {
		const family = meshByDie[dieType] ?? theme
		const data = themeByName[family]
		if (!data.diceAvailable.includes(dieType)) {
			throw new Error(`${dieType} is not available in theme '${family}'.`)
		}
		const physicsProfile = profileByDie[dieType]
		const dieScale = scaleByDie[dieType]
		return {
			theme: family,
			themeColor,
			meshName: data.meshName,
			colorSuffix: getColorSuffix(data, themeColor),
			// carried on the die only when set: the replay draws it at `dieScale`
			look: {
				...(physicsProfile && physicsProfile !== 'default' ? { physicsProfile } : {}),
				...(dieScale && dieScale !== 1 ? { dieScale } : {}),
			},
		}
	}
	const parsedRoll = parseRollNotationInput(notation, themeData.diceAvailable, {
		maxNotationLength: options.maxNotationLength,
		maxDiceCount: options.maxDiceCount,
		maxSides: options.maxSides,
		maxRerollDepth: options.maxRerollDepth,
		allowRerollingMods: true,
	})
	const parsedNotation = parsedRoll.diceGroups
	const { groups, rolls, renderDice } = buildRollData({ parsedNotation, lookFor, delay: options.delay })
	const physics = createPhysicsContext({ Ammo, themes, options, random })
	const stateById = new Map()
	const ensureState = die => {
		if (!stateById.has(die.id)) {
			stateById.set(die.id, {
				id: die.id,
				position: [0, -100, 0],
				quaternion: [0, 0, 0, 1],
				body: null,
				asleep: false,
			})
		}
	}
	renderDice.forEach(ensureState)
	const renderById = new Map(renderDice.map(die => [die.id, die]))
	const scheduledDice = []
	const scheduleDie = die => {
		ensureState(die)
		renderById.set(die.id, die)
		scheduledDice.push(die)
		scheduledDice.sort((a, b) => a.delayMs - b.delayMs)
	}
	renderDice.forEach(scheduleDie)
	const activeBodies = []
	const sleepingBodies = []
	const frameRows = []
	const frameStride = 8
	const dt = 1000 / options.frameRate
	const maxFrames = Math.ceil(options.maxDurationMs / dt)
	const chainFrames = Math.ceil(maxChainMs / dt)
	let endFrame = maxFrames

	const pushFrame = () => {
		const row = new Map()
		renderDice.forEach(die => {
			const state = stateById.get(die.id)
			row.set(die.id, [
				die.id,
				state.position[0],
				state.position[1],
				state.position[2],
				state.quaternion[0],
				state.quaternion[1],
				state.quaternion[2],
				state.quaternion[3],
			])
		})
		frameRows.push(row)
	}

	const materializeResults = () => {
		const valueByRenderId = new Map()
		renderDice.forEach(renderDie => {
			const state = stateById.get(renderDie.id)
			valueByRenderId.set(renderDie.id, resolveDieValue({ renderDie, state, themeData: themeByName[renderDie.theme] }))
		})

		rollResults = rolls.map(roll => {
			let value = valueByRenderId.get(roll.id)
			if (roll.sides === 100 && roll.data !== 'single') {
				value = percentileValue(value, valueByRenderId.get(roll.id + 10000))
			}
			return {
				...roll,
				value,
			}
		})

		results = groups.map(group => {
			const groupRolls = rollResults.filter(roll => roll.groupId === group.id)
			const value = groupRolls.reduce((total, roll) => total + roll.value, 0) + group.modifier
			return {
				id: group.id,
				qty: groupRolls.length,
				sides: group.sides,
				modifier: group.modifier,
				notation: group.notation,
				reroll: !!group.reroll,
				value,
				rolls: groupRolls.map(({ collectionId, id, meshName, ...roll }) => roll),
			}
		})
	}

	const flattenFrameRows = () => {
		const floats = []
		const lastState = new Map()
		const offscreenState = die => [
			die.id,
			0,
			-100,
			0,
			0,
			0,
			0,
			1,
		]

		frameRows.forEach(row => {
			renderDice.forEach(die => {
				const state = row.get(die.id) || lastState.get(die.id) || offscreenState(die)
				lastState.set(die.id, state)
				floats.push(...state)
			})
		})
		return new Float32Array(floats)
	}

	let elapsed = 0
	let timedOut = false
	let rollResults
	let results
	let finalResult
	let rerollCount = 0
	let complete = false
	try {
		for (let frame = 0; frame < endFrame; frame++) {
			while (scheduledDice.length && scheduledDice[0].delayMs <= elapsed) {
				const renderDie = scheduledDice.shift()
				const body = physics.addDie(renderDie)
				const state = stateById.get(renderDie.id)
				state.body = body
				activeBodies.push(body)
			}

			physics.physicsWorld.stepSimulation(dt / 1000, 2, 1 / 90)

			for (let i = activeBodies.length - 1; i >= 0; i--) {
				const body = activeBodies[i]
				const transform = physics.getTransform(body)
				const state = stateById.get(body.id)
				if (transform) {
					state.position = transform.position
					state.quaternion = transform.quaternion
				}

				const speed = body.getLinearVelocity().length()
				const spin = body.getAngularVelocity().length()
				const still = speed < .01 && spin < .005
				const nearly = speed < stopRule.tipSpeed && spin < stopRule.tipSpin
				// a tipped die that has come down flat need not creep to a full stop
				const resting = body.tips > 0 && speed < stopRule.restSpeed && spin < stopRule.restSpin
				let stop = still || body.timeout < 0
				body.calm = nearly ? body.calm + 1 : 0
				if (stop || nearly || resting) {
					const renderDie = renderById.get(body.id)
					const lean = leanOf({ renderDie, state, themeData: themeByName[renderDie.theme] })
					if (lean.cos >= stopRule.flatCos) {
						stop ||= resting
					} else if (body.tips < stopRule.maxTips && body.timeout > -stopRule.extraMs) {
						stop = false
						// only a die that has all but stopped is tipped: one still rolling is left to roll
						if (body.calm >= stopRule.calmFrames) {
							body.tips++
							physics.tip(body, clearOf(state, stateById.values()), lean, body.tips)
							body.calm = 0
						}
					}
				}
				if (stop) {
					state.asleep = true
					body.asleep = true
					body.setMassProps(0, physics.vec(0, 0, 0))
					body.forceActivationState(3)
					body.setLinearVelocity(physics.vec(0, 0, 0))
					body.setAngularVelocity(physics.vec(0, 0, 0))
					sleepingBodies.push(activeBodies.splice(i, 1)[0])
				} else {
					body.timeout -= dt
				}
			}

			pushFrame()

			if (!scheduledDice.length && activeBodies.length === 0 && sleepingBodies.length === renderDice.length) {
				materializeResults()
				const parserRun = parsedRoll.parsedTree
					? runParserWithPhysicalRolls(parsedRoll.parsedTree, results, {
						maxRerollDepth: options.maxRerollDepth,
					})
					: { complete: true }

				if (parserRun.complete) {
					finalResult = computeFinalResult(parsedRoll.parsedTree, results, {
						originalNotation: parsedRoll.originalNotation || (Array.isArray(notation) ? notation.join(',') : String(notation)),
						maxRerollDepth: options.maxRerollDepth,
					})
					complete = true
					break
				}

				if (rerollCount >= options.maxRerollDepth) {
					throw new Error(`Roll notation exceeded the maximum reroll/explode depth of ${options.maxRerollDepth}.`)
				}
				if (rolls.length + 1 > options.maxDiceCount) {
					throw new Error(`Roll notation requests more than the maximum dice count of ${options.maxDiceCount}.`)
				}
				const previousRenderDiceCount = renderDice.length
				appendRequestedRollData({
					requestedRoll: parserRun.requestedRoll,
					groups,
					rolls,
					renderDice,
					lookFor,
					delay: options.delay,
					elapsed,
				})
				renderDice.slice(previousRenderDiceCount).forEach(scheduleDie)
				rerollCount++
				const room = Math.min(chainFrames, Math.floor(maxChainDieFrames / renderDice.length))
				endFrame = Math.max(endFrame, Math.min(frame + 1 + maxFrames, room))
			}
			elapsed += dt
			if (frame === endFrame - 1) {
				timedOut = true
			}
		}
		if (!complete && !timedOut) {
			materializeResults()
			finalResult = computeFinalResult(parsedRoll.parsedTree, results, {
				originalNotation: parsedRoll.originalNotation || (Array.isArray(notation) ? notation.join(',') : String(notation)),
				maxRerollDepth: options.maxRerollDepth,
			})
			complete = true
		}
	} finally {
		physics.cleanup()
	}

	if (!complete && !finalResult) {
		timedOut = true
		if (rerollCount) {
			throw new Error(`Roll notation was still rerolling or exploding when its ${Math.round(endFrame * dt / 1000)} s of simulation ran out.`)
		}
		if (results) {
			finalResult = computeFinalResult(parsedRoll.parsedTree, results, {
				originalNotation: parsedRoll.originalNotation || (Array.isArray(notation) ? notation.join(',') : String(notation)),
				maxRerollDepth: options.maxRerollDepth,
			})
		}
	}

	const frameData = flattenFrameRows()
	const frameCount = renderDice.length ? frameData.length / (renderDice.length * frameStride) : 0
	const flattenedRolls = results?.flatMap(group => group.rolls || []) || []

	return {
		version: 1,
		metadata: {
			notation: parsedRoll.originalNotation || (Array.isArray(notation) ? notation.join(',') : String(notation)),
			generatedAt: new Date().toISOString(),
			seed: seed === undefined || seed === null || seed === '' ? null : String(seed),
			theme,
			themeColor,
			timedOut,
			config: {
				width: options.width,
				height: options.height,
				scale: options.scale,
				frameRate: options.frameRate,
				delay: options.delay,
				settleTimeout: options.settleTimeout,
			},
			results,
			finalResult,
			rolls: flattenedRolls,
			renderDice: renderDice.map(({ delayMs, newStartPoint, ...die }) => die),
			frame: {
				type: 'Float32Array',
				fields: ['id', 'px', 'py', 'pz', 'qx', 'qy', 'qz', 'qw'],
				stride: frameStride,
				dieCount: renderDice.length,
				frameCount,
				frameRate: options.frameRate,
				length: frameData.length,
				durationMs: Math.round(frameCount * dt),
			},
		},
		frames: {
			type: 'Float32Array',
			encoding: 'base64',
			littleEndian: true,
			length: frameData.length,
			data: encodeFrames(frameData),
		},
	}
}
