const defaultFov = .25
// roughly where a resting die's centre sits below the camera
const diceDistance = 35

// How the top-down camera must stand for a `table` ({width, depth}) to fit a screen of
// `screenAspect`: `turned` a quarter on an upright screen, so the table's long side runs down it, and
// a vertical field of view that is never narrower than the ordinary one.
function fitTableView(table, screenAspect) {
  const turned = screenAspect < 1
  const [across, down] = turned ? [table.depth, table.width] : [table.width, table.depth]
  const halfHeight = Math.max(down / 2, across / 2 / screenAspect)
  return { turned, fov: Math.max(defaultFov, 2 * Math.atan(halfHeight / diceDistance)) }
}

export { defaultFov, diceDistance, fitTableView }
