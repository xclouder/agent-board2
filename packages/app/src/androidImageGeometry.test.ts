import { expect, it } from "vitest";
import { containAndroidImage, fitAndroidImage, zoomAndroidImage } from "./androidImageGeometry";

it("fits the photo proportionally inside the screen without enlarging small images", () => {
  expect(fitAndroidImage({ width: 1000, height: 500 }, { width: 432, height: 232 })).toEqual({ width: 400, height: 200 });
  expect(fitAndroidImage({ width: 120, height: 200 }, { width: 432, height: 432 })).toEqual({ width: 120, height: 200 });
});

it("keeps the point between the viewer's fingers anchored as the pinch moves", () => {
  const fit = { width: 380, height: 600 };
  const viewport = { width: 400, height: 620 };
  const actual = zoomAndroidImage({ x: 10, y: 10, zoom: 1 }, 2, { x: 185, y: 260 }, { x: 205, y: 275 }, fit, viewport);
  expect(actual).toEqual({ x: -145, y: -225, zoom: 2 });
});

it("prevents panning an enlarged image beyond its edges and centers a fitted axis", () => {
  expect(containAndroidImage({ zoom: 2, x: -900, y: 70 }, { width: 380, height: 120 }, { width: 400, height: 420 }))
    .toEqual({ zoom: 2, x: -360, y: 90 });
});
