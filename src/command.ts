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

export type Reducer<State, Action> = (
  state: State,
  action: Action,
  executionTime: Date,
) => State;

export function commandFactoriesToReducerAdapter<
  State,
  Action extends { type: string; payload: unknown },
>(commands: CommandFactory<State, unknown>[]): Reducer<State, Action> {
  return (state, action, executionTime) => {
    const command = commands.find((command) => command._type === action.type);
    if (!command) {
      throw new Error(`Unknown command type: ${action.type}`);
    }
    return command(action.payload).dispatch(state, executionTime);
  };
}

export function commandToAction<State, Input>(command: Command<State, Input>) {
  return { type: command.type, payload: command.input };
}
