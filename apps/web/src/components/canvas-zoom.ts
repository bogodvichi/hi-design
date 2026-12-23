// Fit is the smaller ratio after reserving room for the surrounding controls.
// Exceptionally large images must still be able to fit below 10%.
export function minimumZoom(fit: number) {
  return fit >= 2 ? 1 : fit > 1 ? .5 : Math.min(.1, fit);
}

export function zoomLabel(scale: number) {
  return Number((scale * 100).toFixed(scale >= 10 ? 0 : scale < .1 ? 2 : 1)) + '%';
}
