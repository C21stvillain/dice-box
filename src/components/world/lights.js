import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent'

const defaultOptions = {
  enableShadows: true
}

function createLights(options = defaultOptions) {
  const { enableShadows, shadowTransparency, intensity, scene } = options
  const d_light = new DirectionalLight("DirectionalLight", new Vector3(-0.3, -1, 0.4), scene)
  d_light.position = new Vector3(-50,65,-50)
  d_light.intensity = .65 * intensity
  
  const h_light = new HemisphericLight("HemisphericLight", new Vector3(1, 1, 0), scene)
  h_light.intensity = .4 * intensity
  
  if(enableShadows){
    d_light.shadowMinZ = 1
    d_light.shadowMaxZ = 70
		// d_light.autoCalcShadowZBounds = true
    d_light.shadowGenerator = new ShadowGenerator(2048, d_light);
    // Depth-compare (PCF) shadows where the GPU has shadow samplers (WebGL2): smooth edges for about a third of the
    // close-exponential shadow pass's fill work, the pass that dominated a rolling frame on a phone-sized canvas.
    // Without them Babylon would swap PCF for Poisson sampling, so those devices keep the old shadows.
    if (scene.getEngine()._features.supportShadowSamplers) {
      d_light.shadowGenerator.usePercentageCloserFiltering = true
      d_light.shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_MEDIUM
    } else {
      d_light.shadowGenerator.useCloseExponentialShadowMap = true
    }
    d_light.shadowGenerator.darkness = shadowTransparency
    // d_light.shadowGenerator.usePoissonSampling = true
    // d_light.shadowGenerator.bias = .01
  }

  return {directional: d_light, hemispheric: h_light}
}

export { createLights }