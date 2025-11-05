import { parse, stringify } from "superjson";
import { trySync, type Result } from "./result.ts";

export type Serializer = {
  serialize: <S>(state: S) => Result<string, Error>;
  deserialize: <S>(json: string) => Result<S, Error>;
};

export type SerializerDep = {
  serializer: Serializer;
};

const superjsonSerialize: Serializer["serialize"] = <S>(state: S) => {
  return trySync(
    () => stringify(state),
    (error) => Error(`Failed to serialize state`, { cause: error }),
  );
};

const superjsonDeserialize: Serializer["deserialize"] = <S>(json: string) => {
  return trySync(
    () => parse(json) as S,
    (error) => Error(`Failed to deserialize state`, { cause: error }),
  );
};

export function createSuperjsonSerializer(): Serializer {
  return {
    serialize: superjsonSerialize,
    deserialize: superjsonDeserialize,
  };
}
