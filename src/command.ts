export type Command<State, Input> = Readonly<{
  type: string;
  input: Input;
  dispatch: (state: State, executionTime: Date) => State;
}>;
export type CommandFactory<State, Input> = ((
  input: Input,
) => Command<State, Input>) & { _type: Readonly<string> };

export function createCommandFactory<State, Input>(
  type: Readonly<string>,
  internalDispatch: (arg: {
    state: State;
    executionTime: Date;
    input: Input;
  }) => State,
): CommandFactory<State, Input> {
  const factory = (input: Input) => {
    const dispatch = (state: State, executionTime: Date) =>
      internalDispatch({ state, executionTime, input });

    return {
      type,
      input,
      dispatch,
    };
  };

  factory._type = type;

  return factory;
}
