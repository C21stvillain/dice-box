// Builds the extra mesh family from the upstream 3d-dice/dice-themes files in assets-src/dice-themes
// (MIT, see its LICENSE) into public/assets/dice-box/themes/<family>/. Run: node scripts/build-mesh-families.js
// Needs sharp (already in node_modules through the build tools; `npm i --no-save sharp` if not).
//
// smoothPip: the smooth set with the upstream smooth-pip d6 drawn in place of the numbered d6. The pip mesh's
//            UVs are scaled into the rectangle the numbered d6 used, so the family keeps one atlas; the d6
//            keeps the smooth cube collider (the same throw as the numbered smooth d6) and reads the pips of
//            the face whose normal matches.
// The upstream gemstone set is left out: its crystal d20 shows two numbers on the side it lands on.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const root = path.resolve(import.meta.dirname, '..')
const src = path.join(root, 'assets-src/dice-themes')
const themes = path.join(root, 'public/assets/dice-box/themes')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const writeJson = (file, value, pretty) => fs.writeFileSync(file, (pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)) + '\n')

const sub = (a, b) => a.map((v, i) => v - b[i])
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = a => { const l = Math.hypot(...a); return a.map(v => v / l) }
const triangleNormals = mesh => {
	const p = i => mesh.positions.slice(i * 3, i * 3 + 3)
	const out = []
	for (let t = 0; t < mesh.indices.length / 3; t++) {
		const [a, b, c] = [0, 1, 2].map(k => p(mesh.indices[t * 3 + k]))
		out.push(unit(cross(sub(b, a), sub(c, a))))
	}
	return out
}

const uvBox = mesh => {
	const box = [Infinity, Infinity, -Infinity, -Infinity]
	for (let i = 0; i < mesh.uvs.length; i += 2) {
		box[0] = Math.min(box[0], mesh.uvs[i]); box[1] = Math.min(box[1], mesh.uvs[i + 1])
		box[2] = Math.max(box[2], mesh.uvs[i]); box[3] = Math.max(box[3], mesh.uvs[i + 1])
	}
	return box
}

// Texels (size x size, image rows top down) covered by a mesh's triangles, grown by `grow` texels.
const coverage = (meshes, size, grow) => {
	const hit = new Uint8Array(size * size)
	for (const mesh of meshes) for (let t = 0; t < mesh.indices.length / 3; t++) {
		const [a, b, c] = [0, 1, 2].map(k => { const i = mesh.indices[t * 3 + k]; return [mesh.uvs[i * 2] * size, (1 - mesh.uvs[i * 2 + 1]) * size] })
		const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(size - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
		const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
			const p = [x + 0.5, y + 0.5]
			const e = (u, v) => (v[0] - u[0]) * (p[1] - u[1]) - (v[1] - u[1]) * (p[0] - u[0])
			const w = [e(a, b), e(b, c), e(c, a)]
			if (w.every(v => v >= 0) || w.every(v => v <= 0)) hit[y * size + x] = 1
		}
	}
	if (!grow) return hit
	const out = new Uint8Array(hit)
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
		if (!hit[y * size + x]) continue
		for (let dy = -grow; dy <= grow; dy++) for (let dx = -grow; dx <= grow; dx++) {
			const yy = y + dy, xx = x + dx
			if (yy >= 0 && yy < size && xx >= 0 && xx < size) out[yy * size + xx] = 1
		}
	}
	return out
}

const smoothPip = async () => {
	const out = path.join(themes, 'smoothPip')
	fs.mkdirSync(out, { recursive: true })
	const smoothDir = path.join(themes, 'smooth')
	const pipDir = path.join(src, 'smooth-pip')
	const smooth = readJson(path.join(smoothDir, 'smoothDice.json'))
	const pips = readJson(path.join(pipDir, 'smooth-pip.json'))
	const d6 = smooth.meshes.find(m => m.name === 'd6')
	const pip = pips.meshes.find(m => m.name === 'pip')
	const cube = smooth.meshes.find(m => m.name === 'd6_collider')
	const pipCollider = pips.meshes.find(m => m.name === 'pip_collider')

	const [tu, tv, tu1, tv1] = uvBox(d6)
	const [su, sv, su1, sv1] = uvBox(pip)
	const scale = Math.min((tu1 - tu) / (su1 - su), (tv1 - tv) / (sv1 - sv))
	const uvs = pip.uvs.map((value, i) => i % 2 ? tv + (value - sv) * scale : tu + (value - su) * scale)
	const pipD6 = { ...pip, name: 'd6', id: 'd6', position: d6.position, rotationQuaternion: d6.rotationQuaternion, scaling: d6.scaling, uvs }

	// The cube collider's faces read the pip die's value for the same direction.
	const pipNormals = triangleNormals(pipCollider)
	const faceMap = Object.fromEntries(triangleNormals(cube).map((n, t) => {
		let best = -2, value
		pipNormals.forEach((m, k) => { const d = dot(n, m); if (d > best && pips.colliderFaceMap.pip[k] !== undefined) { best = d; value = pips.colliderFaceMap.pip[k] } })
		if (best < 0.999) throw new Error(`No pip face matches cube collider triangle ${t} (best ${best}).`)
		return [t, value]
	}))
	const values = Object.values(faceMap).sort().join('')
	if (values !== '112233445566') throw new Error(`Pip faces read ${values}, expected each of 1-6 twice.`)

	const meshes = smooth.meshes.map(m => m.name === 'd6' ? pipD6 : m)
	writeJson(path.join(out, 'smoothPipDice.json'), { ...smooth, meshes, colliderFaceMap: { ...smooth.colliderFaceMap, d6: faceMap } })

	// Atlases: the smooth ones, with the pip atlas (scaled the same way) inside the d6 rectangle wherever no
	// other die draws. Each atlas at its own size (the normal map is half the colour's).
	const otherDice = smooth.meshes.filter(m => m.uvs && m.name !== 'd6' && !m.name.includes('collider'))
	const merge = async (base, donor, file) => {
		const { width: size, hasAlpha, paletteBitDepth } = await sharp(base).metadata()
		const drawn = coverage(otherDice, size, 0)
		const clash = coverage([pipD6], size, 0).reduce((n, hit, i) => n + (hit && drawn[i] ? 1 : 0), 0)
		if (clash) throw new Error(`The pip d6 would draw over ${clash} texels of other dice in ${file}.`)
		const others = coverage(otherDice, size, Math.ceil(3 * size / 1024)) // a margin for filtering
		const rect = [Math.floor(tu * size), Math.floor((1 - tv1) * size), Math.ceil(tu1 * size), Math.ceil((1 - tv) * size)]
		const pipSize = Math.round(size * scale)
		// Where the scaled pip atlas's corner lands: x = u * size, rows run down from v = 1.
		const left = Math.round((tu - su * scale) * size)
		const top = Math.round((1 - (tv + (1 - sv) * scale)) * size)
		const { data } = await sharp(base).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
		const pipData = await sharp(donor).ensureAlpha().resize(pipSize, pipSize, { kernel: 'lanczos3' }).raw().toBuffer()
		for (let y = rect[1]; y < rect[3]; y++) for (let x = rect[0]; x < rect[2]; x++) {
			const i = y * size + x
			if (others[i]) continue
			const px = x - left, py = y - top
			if (px < 0 || py < 0 || px >= pipSize || py >= pipSize) continue
			for (let c = 0; c < 4; c++) data[i * 4 + c] = pipData[(py * pipSize + px) * 4 + c]
		}
		const image = sharp(data, { raw: { width: size, height: size, channels: 4 } })
		await (hasAlpha ? image : image.removeAlpha()).png({ compressionLevel: 9, palette: Boolean(paletteBitDepth) }).toFile(path.join(out, file))
	}
	await merge(path.join(smoothDir, 'diffuse-light.png'), path.join(pipDir, 'pips-light.png'), 'diffuse-light.png')
	await merge(path.join(smoothDir, 'diffuse-dark.png'), path.join(pipDir, 'pips-dark.png'), 'diffuse-dark.png')
	await merge(path.join(smoothDir, 'normal.png'), path.join(pipDir, 'pips-normal.png'), 'normal.png')
	const config = readJson(path.join(smoothDir, 'theme.config.json'))
	writeJson(path.join(out, 'theme.config.json'), {
		...config, name: 'Smooth Pip Dice', systemName: 'smoothPip', author: 'Frank Ali (3d-dice/dice-themes, MIT)', meshName: 'smoothPipDice', meshFile: 'smoothPipDice.json',
	}, true)
}

await smoothPip()
console.log('Built smoothPip into', themes)
