export function createSimpleStore<T>(initialValue: T): SimpleStore<T> {
  let value = initialValue;

  return {
    get: () => value,
    set: (newValue) => {
      value = newValue;
    },
  };
}

export type SimpleStore<T> = {
  get: () => T;
  set: (newValue: T) => void;
};
