/**
 * ⏳
 *
 * @module
 */

/** Retrieves the current time in milliseconds, similar to `Date.now()`. */
export type Time = {
  readonly now: () => number;
};

export type TimeDep = {
  readonly time: Time;
};

/** Creates a {@link Time} using Date.now(). */
export const createTime = (): Time => {
  const time: Time = {
    now: () => {
      return new Date().getTime();
    },
  };
  return time;
};

/**
 * Creates a {@link Time} that returns a monotonically increasing number based on
 * a queueMicrotask.
 */
export const createTestTime = (): Time => {
  let now = 0;
  const time: Time = {
    now: () => {
      const current = now;
      queueMicrotask(() => {
        now++;
      });
      return current;
    },
  };
  return time;
};
