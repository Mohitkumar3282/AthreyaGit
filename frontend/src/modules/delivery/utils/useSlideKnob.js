import { useEffect } from "react";
import { animate, useMotionValue } from "framer-motion";

const KNOB_END = 280;

/**
 * Position of a "slide to ..." knob. Put the result in `style={{ x }}`.
 *
 * `animate={{ x: done ? 280 : 0 }}` alone left the knob where the finger let
 * go: a refused or half-finished slide never changes that target, so nothing
 * moved it back and the rider could not slide again.
 */
export function useSlideKnob(isComplete, dragX) {
  const x = useMotionValue(0);
  const released = dragX === 0;

  useEffect(() => {
    if (isComplete) animate(x, KNOB_END);
    else if (released) animate(x, 0);
  }, [isComplete, released, x]);

  return x;
}
