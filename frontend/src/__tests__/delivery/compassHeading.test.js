import { angleBetween, headingFromOrientation } from "../../modules/delivery/utils/useCompassHeading.js";

const near = (actual, expected) => expect(angleBetween(actual, expected)).toBeLessThan(1);
// `alpha` counts anticlockwise, a compass clockwise.
const facing = (compass, beta, gamma = 0) => ({ alpha: (360 - compass) % 360, beta, gamma });

describe("compass direction from the phone's angles", () => {
  test.each([0, 45, 90, 180, 270, 315])("facing %i deg: flat, tilted and upright agree", (deg) => {
    near(headingFromOrientation(facing(deg, 0)), deg);
    near(headingFromOrientation(facing(deg, 45)), deg);
    near(headingFromOrientation(facing(deg, 89)), deg);
  });

  test("phone turned sideways (landscape) still points where the screen's top points", () => {
    // Phone turned a quarter left: its top points west, the screen's top north.
    near(headingFromOrientation(facing(270, 0), 90), 0);
    near(headingFromOrientation(facing(90, 0), 270), 0);
  });

  test("no sensor values: no direction", () => {
    expect(headingFromOrientation({ alpha: null, beta: null, gamma: null })).toBeNull();
  });
});
