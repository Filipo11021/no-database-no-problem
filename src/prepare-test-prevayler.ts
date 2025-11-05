import { createPrevayler } from "./index.ts";
import { createCommandFactory, type CommandFactory } from "./command.ts";
import { createTestTime } from "./utils/time.ts";
import { createInMemoryFileSystem } from "./utils/file-system.ts";
import { createSuperjsonSerializer } from "./utils/serializer.ts";

type Contact = {
  name: string;
  createdAt: Date;
};

type ContactState = {
  contacts: Contact[];
};

export const addContactCommand = createCommandFactory<
  ContactState,
  Readonly<string>
>("addContact", ({ state, input, executionTime }) => {
  return {
    ...state,
    contacts: [...state.contacts, { name: input, createdAt: executionTime }],
  };
});

export const throwErrorCommand = createCommandFactory<
  ContactState,
  Readonly<null>
>("throwErrorRead", () => {
  throw new Error("Simulating a bug");
});

export const doNothingCommand = createCommandFactory<
  ContactState,
  Readonly<null>
>("doNothing", ({ state }) => {
  return state;
});

export function createTestPrevayler() {
  const time = createTestTime();
  const fileSystem = createInMemoryFileSystem();
  const serializer = createSuperjsonSerializer();

  return function ({
    commands,
    initialState = { contacts: [] },
  }: {
    commands: CommandFactory<ContactState, any>[];
    initialState?: ContactState;
  }) {
    return createPrevayler(
      {
        commands,
        initialSystem: initialState,
        journalDirectory: "test-journal",
      },
      { time, fileSystem, serializer },
    );
  };
}
