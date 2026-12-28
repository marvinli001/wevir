import { describe, expect, it } from 'vitest';
import { base64Bytes, fitWithin, PHOTO_MAX_EDGE, zoomPhoto } from './photo-size';

describe('photo size', () => {
  it('scales the long edge down to the limit and keeps the aspect ratio', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: PHOTO_MAX_EDGE, height: 1500 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1500, height: PHOTO_MAX_EDGE });
    expect(fitWithin(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(fitWithin(10000, 1)).toEqual({ width: PHOTO_MAX_EDGE, height: 1 });
  });

  it('counts decoded base64 bytes', () => {
    expect(base64Bytes('YQ==')).toBe(1);
    expect(base64Bytes('YWI=')).toBe(2);
    expect(base64Bytes('YWJj')).toBe(3);
  });
});

it('keeps a pinch anchored, clamps pan to the actual image and resets at 1x', () => {
  const box = { width: 300, height: 600 };
  const initial = { scale: 1, x: 0, y: 0 };
  const fingers = { x: 50, y: 20, distance: 50 };
  const zoom = zoomPhoto(initial, fingers, { ...fingers, distance: 100 }, box, 2);
  expect(zoom).toEqual({ scale: 2, x: -50, y: 0 });
  const single = { x: 0, y: 0, distance: 0 };
  expect(zoomPhoto(zoom, fingers, single, box, 2)).toEqual(zoom);
  expect(zoomPhoto(zoom, single, { ...single, x: 600, y: 200 }, box, 2)).toEqual({
    scale: 2,
    x: 150,
    y: 0,
  });
  expect(zoomPhoto(zoom, fingers, { ...fingers, distance: 1 }, box, 2).scale).toBe(1);
});
