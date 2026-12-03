import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { TargetCamera } from '@babylonjs/core/Cameras/targetCamera'
import { defaultFov, fitTableView } from './fitTable'

const cameraDistance = 36.5

// A recording was thrown on its own table, whatever shape this screen is. No `table` (a local roll,
// whose physics already fits the canvas) restores the ordinary view.
function fitCamera(camera, table, screenAspect) {
  const { turned, fov } = table ? fitTableView(table, screenAspect) : { turned: false, fov: defaultFov }
  // `heading` is the one `createCamera` left: the upright turn is relative to it
  camera.rotation.y = camera.metadata.heading + (turned ? Math.PI / 2 : 0)
  camera.fov = fov
}

// this module has dynamically loaded modules so it's been made async
function createCamera(options) {
  const { scene } = options
  let camera

	camera = new TargetCamera("TargetCamera1", new Vector3(0, cameraDistance, 0), scene)
	camera.fov = defaultFov
	camera.minZ = 5
	camera.maxZ = cameraDistance + 1
  camera.setTarget(Vector3.Zero())
  camera.metadata = { heading: camera.rotation.y }
  return camera
}

export { createCamera, fitCamera }