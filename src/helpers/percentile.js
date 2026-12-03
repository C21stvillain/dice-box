// A percentile roll: the tens die (00-90) plus the ones die, whose 0 face (written 10 on some
// meshes) counts nothing. 00 with 0 is 100.
export const percentileValue = (tens, ones) => (tens + ones % 10) || 100
