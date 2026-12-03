// Babylon's StandardMaterial has no per-pixel mask for its reflection, so one line is added to its shader
// where the reflection's strength is applied.
const ANCHOR = 'reflectionColor.rgb*=vReflectionInfos.x;'

export const maskReflectionShader = shader => {
	if (!shader.includes(ANCHOR)) {
		throw new Error('The Babylon reflection shader changed: the reflection mask has nowhere to go.')
	}
	return shader.replace(ANCHOR, `${ANCHOR}\nreflectionColor.rgb*=texture2D(reflectionMaskSampler,vDiffuseUV+uvOffset).rgb;\n`)
}
