import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

const MIN_SCALE = 1;
const MAX_SCALE = 5;

/**
 * How long a finger stays down before it is a hold rather than a tap.
 *
 * Android's own long press is 500ms, and a tap costs more to lose than a
 * hold costs to wait for: the hold that wins a press this long takes the
 * tap with it, so a lingering tap at 400 came out as neither the controls
 * appearing nor anything else visibly happening.
 */
export const HOLD_MS = 500;
/** How far it may wander while held before it is a drag instead. */
const HOLD_SLOP = 24;

type Props = {
  /** The area the content fills, measured by the caller. */
  width: number;
  height: number;
  /**
   * A single tap, handed straight on, with where it landed: pixels from the
   * left edge of the content. The caller needs that to tell one side of the
   * video from the other.
   */
  onTap: (x: number) => void;
  /** Called when the content starts or stops being zoomed in. */
  onZoomChange?: (zoomed: boolean) => void;
  /**
   * A finger has been held down on the content, and has come back up.
   *
   * The end is reported even when the hold was cancelled rather than
   * finished, so whatever the start turned on can always be turned off.
   * It can also arrive without a start, when a finger lifts too soon for
   * the hold to count: the caller decides what that means.
   */
  onHoldStart?: () => void;
  onHoldEnd?: () => void;
  /** Put back to 1x whenever this changes. */
  resetKey?: string | number;
  accessibilityLabel: string;
  children: React.ReactNode;
};

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/**
 * Anything, pinched and dragged.
 *
 * Written for the video surface, which cannot use ZoomablePhoto: that renders
 * an Image of its own. The two hold the same arithmetic, and the photo could
 * move onto this later -- it is not moved here, because photo zoom has just
 * been got working and this change has no business risking it.
 *
 * It deliberately claims no double tap. The player reads one itself -- a
 * pause or a jump, depending on which side was hit -- and a second opinion
 * about what two taps mean would take that away.
 */
export function ZoomableSurface({
  width,
  height,
  onTap,
  onZoomChange,
  onHoldStart,
  onHoldEnd,
  resetKey,
  accessibilityLabel,
  children,
}: Props) {
  const scale = useRef(new Animated.Value(1)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;

  // The gestures need values they can read synchronously, which an
  // Animated.Value is not, so the same numbers are kept alongside.
  const now = useRef({ scale: 1, x: 0, y: 0 });
  const pinchStart = useRef({ scale: 1, x: 0, y: 0 });
  const panStart = useRef({ scale: 1, x: 0, y: 0 });
  const zoomed = useRef(false);

  /**
   * The same fact as the ref, as state, so the gestures are rebuilt.
   *
   * The pan has to be switched off while the content fits, not merely made to
   * do nothing: an enabled gesture claims the touch even when its handler
   * returns straight away, which is how a pan like this one once stopped a
   * pager from ever seeing a drag.
   */
  const [zoomedIn, setZoomedIn] = useState(false);

  const limit = useCallback(
    (value: number, extent: number, atScale: number) => {
      const slack = Math.max(0, (extent * atScale - extent) / 2);
      return clamp(value, -slack, slack);
    },
    [],
  );

  const apply = useCallback(
    (next: { scale: number; x: number; y: number }) => {
      now.current = next;
      scale.setValue(next.scale);
      x.setValue(next.x);
      y.setValue(next.y);

      const isZoomed = next.scale > MIN_SCALE + 0.01;
      if (isZoomed !== zoomed.current) {
        zoomed.current = isZoomed;
        setZoomedIn(isZoomed);
        onZoomChange?.(isZoomed);
      }
    },
    [onZoomChange, scale, x, y],
  );

  const reset = useCallback(() => {
    apply({ scale: 1, x: 0, y: 0 });
  }, [apply]);

  // A new video, or leaving full screen, starts again at 1x. Coming back to a
  // picture still blown up and half off the surface would be a puzzle.
  useEffect(() => {
    reset();
  }, [resetKey, reset]);

  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .onStart(() => {
        pinchStart.current = { ...now.current };
      })
      .onUpdate(event => {
        const from = pinchStart.current;
        const next = clamp(from.scale * event.scale, MIN_SCALE, MAX_SCALE);

        // Hold the point between the fingers: where it sat before the scale
        // is where it sits after, so the picture grows out of the spot being
        // looked at rather than out of the middle.
        const focalX = event.focalX - width / 2;
        const focalY = event.focalY - height / 2;
        const ratio = next / from.scale;

        apply({
          scale: next,
          x: limit(focalX - (focalX - from.x) * ratio, width, next),
          y: limit(focalY - (focalY - from.y) * ratio, height, next),
        });
      })
      .onEnd(() => {
        if (now.current.scale <= MIN_SCALE + 0.01) reset();
      })
      .runOnJS(true);

    const pan = Gesture.Pan()
      .enabled(zoomedIn)
      // One finger. Two are a pinch, and the pinch already decides where the
      // picture goes by holding the point under them.
      .minPointers(1)
      .maxPointers(1)
      .onStart(() => {
        panStart.current = { ...now.current };
      })
      .onUpdate(event => {
        apply({
          scale: now.current.scale,
          x: limit(
            panStart.current.x + event.translationX,
            width,
            now.current.scale,
          ),
          y: limit(
            panStart.current.y + event.translationY,
            height,
            now.current.scale,
          ),
        });
      })
      .runOnJS(true);

    // Every tap, including each half of a double tap. What two of them mean
    // is the caller's business, not this component's.
    const tap = Gesture.Tap()
      .numberOfTaps(1)
      .onEnd(event => onTap(event.x))
      .runOnJS(true);

    // Held down. Off while zoomed in: there a slow drag of the magnified
    // picture begins exactly like a hold, and reading it as one would run
    // the video off instead of moving the picture.
    //
    // One finger exactly, so the two that start a pinch are never taken
    // for a hold on the way to it.
    const hold = Gesture.LongPress()
      .enabled(onHoldStart !== undefined && !zoomedIn)
      .numberOfPointers(1)
      .minDuration(HOLD_MS)
      .maxDistance(HOLD_SLOP)
      .onStart(() => onHoldStart?.())
      // onFinalize rather than onEnd, so a hold that is cancelled gives
      // back whatever it took as surely as one that is let go of.
      .onFinalize(() => onHoldEnd?.())
      .runOnJS(true);

    /*
      The hold cannot be put in an Exclusive with the pinch.

      Exclusive makes each group wait for every group before it to fail,
      and a Pinch given one finger does not fail -- it sits undecided until
      the touch is over. A tap survives that, because a tap is only known
      about once the finger comes up, by which time the pinch has given up.
      A hold has to be decided while the finger is still down, so behind a
      pinch it is never decided at all: this read as the hold simply doing
      nothing.

      So the one-finger pair is its own Exclusive -- the tap waits for the
      hold, which is the one order that matters, since every hold ends in a
      finger coming up and would otherwise also read as a tap -- and that
      pair runs alongside the pinch rather than behind it. A pinch cannot
      raise either of them anyway: both want a single pointer.
    */
    return Gesture.Simultaneous(
      Gesture.Simultaneous(pinch, pan),
      Gesture.Exclusive(hold, tap),
    );
  }, [
    apply,
    height,
    limit,
    onHoldEnd,
    onHoldStart,
    onTap,
    reset,
    width,
    zoomedIn,
  ]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={StyleSheet.absoluteFill}
        accessible
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onAccessibilityTap={() => onTap(width / 2)}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              transform: [
                { translateX: x },
                { translateY: y },
                { scale: scale },
              ],
            },
          ]}>
          {children}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}
